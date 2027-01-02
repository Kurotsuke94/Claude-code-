(function () {
  const { DAYS, DEFT, mkWeekLabel, uuid } = window.MX;

  // ── FIRESTORE ERROR HANDLER ──
  function _fsError(coll) {
    return function (err) {
      const code = err.code || '';
      const link = (err.message || '').match(/https:\/\/\S+/)?.[0] || '';
      if (code === 'failed-precondition') {
        console.warn(
          '────────────────────────\n⚠ Firestore\n\n' +
          'Collection : ' + coll + '\n\nIndex manquant.\n' +
          (link ? 'Lien Firebase :\n' + link + '\n' : '') +
          '────────────────────────'
        );
      } else if (code === 'permission-denied') {
        console.warn('[Firestore] ' + coll + ' — permission refusée :', err.message);
      } else if (code === 'unavailable') {
        console.warn('[Firestore] ' + coll + ' — service indisponible.');
      } else {
        console.error('[Firestore] ' + coll + ' — erreur listener :', err);
      }
    };
  }

  // ── FIRESTORE REFS ──
  const R = {
    week:        () => db.collection("config").doc("week"),
    teams:       () => db.collection("config").doc("teams"),
    alerts:      () => db.collection("config").doc("alerts"),
    assignments: () => db.collection("config").doc("assignments"),
    checks:      () => db.collection("config").doc("checks"),
    tasks:  (key) => db.collection("tasks").doc(key),
    products:    () => db.collection("products"),
    messages:    () => db.collection("messages"),
    users:       () => db.collection("users"),
    usersPrivate: () => db.collection("users_private"),
    logs:        () => db.collection("logs"),
    transfers:   () => db.collection("transfers"),
    missions:    () => db.collection("missions"),
    resp_tasks:  () => db.collection("resp_tasks"),
    fcmTokens:   () => db.collection("fcmTokens")
  };

  // ── LISTENERS (unsubscribe handles) ──
  const _unsub = {};

  function unsubAll() {
    Object.values(_unsub).forEach(fn => fn && fn());
  }

  // ── INITIAL SETUP (first run) ──
  // PREMIER LANCEMENT — reprenable (LOT 0). config/week est le MARQUEUR de fin :
  // il est créé EN DERNIER, après tout le reste. Une initialisation interrompue
  // (refus, réseau) laisse donc config/week absent, et la tentative suivante
  // reprend en créant UNIQUEMENT ce qui manque :
  //   • config (teams, alerts, assignments, checks) et tasks/* : créés dans une
  //     transaction, seulement si le document n'existe pas (jamais écrasé) ;
  //   • products / messages : contenu d'exemple ajouté seulement si la
  //     collection est encore vide (aucun doublon à la reprise).
  // Une base déjà initialisée (config/week présent) n'est jamais touchée.
  async function initDefaults() {
    const weekDoc = await R.week().get();
    if (weekDoc.exists) return;

    const docs = [
      [R.teams(), { matin: ["Jordan"], journee: ["Bryan"], soir: ["Dorian"] }],
      [R.alerts(), {
        matin:   { email: "", deadline: "10:00", active: false, svc: "", tpl: "", key: "" },
        journee: { email: "", deadline: "16:00", active: false, svc: "", tpl: "", key: "" },
        soir:    { email: "", deadline: "22:00", active: false, svc: "", tpl: "", key: "" }
      }],
      [R.assignments(), {}],
      [R.checks(), {}],
    ];
    DAYS.forEach(day => {
      const slots = day.we ? ["soir"] : ["matin", "journee", "soir"];
      slots.forEach(sl => {
        docs.push([R.tasks(`${day.id}_${sl}`), { items: DEFT[sl].map((text, i) => ({ id: uuid(), text, order: i })) }]);
      });
    });
    await db.runTransaction(async tx => {
      const snaps = [];
      for (const [ref] of docs) snaps.push(await tx.get(ref));
      docs.forEach(([ref, data], i) => { if (!snaps[i].exists) tx.set(ref, data); });
    });

    // Contenu d'exemple : identifiants FIXES, créés seulement s'ils sont absents
    // (deux démarrages simultanés créent les mêmes documents, sans doublon).
    if ((await R.products().limit(1).get()).empty) {
      const prods = [
        { name: "Ampoule E27",   ref: "REF-AMP-E27",  qty: 8,  minQty: 10, controller: "", zoneId: "zone-a-definir", location: "À définir" },
        { name: "Gants latex M", ref: "REF-GANT-M",   qty: 25, minQty: 10, controller: "", zoneId: "zone-a-definir", location: "À définir" },
        { name: "Papier A4",     ref: "REF-PAP-A4",   qty: 3,  minQty: 5,  controller: "", zoneId: "zone-a-definir", location: "À définir" },
        { name: "Désinfectant",  ref: "REF-DES-1L",   qty: 7,  minQty: 4,  controller: "", zoneId: "zone-a-definir", location: "À définir" }
      ];
      await _createIfAbsent(prods.map((p, i) => [R.products().doc('seed-product-' + (i + 1)), p]));
    }
    if ((await R.messages().limit(1).get()).empty) {
      await _createIfAbsent([[R.messages().doc('welcome'), {
        author: "Admin",
        title:  "Bienvenue sur Maintix",
        body:   "Plateforme de gestion et maintenance. Consultez les onglets pour vos checklists.",
        ts: firebase.firestore.FieldValue.serverTimestamp()
      }]]);
    }

    // Marqueur de fin — seulement s'il est toujours absent (jamais écrasé).
    await db.runTransaction(async tx => {
      const w = await tx.get(R.week());
      if (!w.exists) tx.set(R.week(), { label: mkWeekLabel(), num: 1 });
    });
  }

  // ── REAL-TIME LISTENERS ──
  function listenWeek(cb) {
    _unsub.week = R.week().onSnapshot(snap => { if (snap.exists) cb(snap.data()); });
    return _unsub.week;
  }
  function listenTeams(cb) {
    _unsub.teams = R.teams().onSnapshot(snap => { if (snap.exists) cb(snap.data()); });
    return _unsub.teams;
  }
  function listenAlerts(cb) {
    _unsub.alerts = R.alerts().onSnapshot(snap => { if (snap.exists) cb(snap.data()); });
    return _unsub.alerts;
  }
  function listenAssignments(cb) {
    _unsub.assignments = R.assignments().onSnapshot(snap => { if (snap.exists) cb(snap.data()); });
    return _unsub.assignments;
  }
  function listenChecks(cb) {
    _unsub.checks = R.checks().onSnapshot(snap => { cb(snap.exists ? _stripMeta(snap.data(), ['_ck', '_ckBy']) : {}); });
    return _unsub.checks;
  }
  function listenTasks(dayId, slot, cb) {
    const key = `${dayId}_${slot}`;
    if (_unsub["tasks_" + key]) _unsub["tasks_" + key]();
    _unsub["tasks_" + key] = R.tasks(key).onSnapshot(snap => {
      cb(snap.exists ? (snap.data().items || []) : []);
    });
    return _unsub["tasks_" + key];
  }
  function listenAllTasks(cb) {
    const offs = [];
    DAYS.forEach(day => {
      const slots = day.we ? ["soir"] : ["matin", "journee", "soir"];
      slots.forEach(sl => { offs.push(listenTasks(day.id, sl, items => cb(day.id, sl, items))); });
    });
    return () => offs.forEach(off => { if (typeof off === 'function') off(); });
  }
  function listenProducts(cb) {
    _unsub.products = R.products().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.products;
  }
  function listenMessages(cb) {
    _unsub.messages = R.messages().orderBy("ts", "desc").limit(50).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.messages;
  }
  function listenUsers(cb) {
    _unsub.users = R.users().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.users;
  }
  function listenLogs(cb) {
    _unsub.logs = R.logs().orderBy("ts", "desc").limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.logs;
  }
  function listenTransfers(cb) {
    _unsub.transfers = R.transfers().orderBy("ts", "desc").limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.transfers;
  }
  function listenMissions(cb) {
    _unsub.missions = R.missions().orderBy("ts", "desc").limit(100).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.missions;
  }

  // ── WRITES ──
  // Phase C3 : _ck / _ckBy désignent la coche écrite et son auteur — les
  // règles vérifient que la clé appartient à l'auteur (technicien).
  function _sessUid() {
    const cu = window.MX && MX.state && MX.state.currentUser;
    if (cu && cu.id) return cu.id;
    return (typeof auth !== 'undefined' && auth.currentUser) ? auth.currentUser.uid : '';
  }
  function _isManager() {
    return !!(window.MX && MX.Auth && (MX.Auth.isAdmin() || (MX.Auth.canSeeAll && MX.Auth.canSeeAll())));
  }
  function _stripMeta(data, keys) {
    const o = Object.assign({}, data || {});
    keys.forEach(k => { delete o[k]; });
    return o;
  }
  async function setCheck(taskKey, done) { await R.checks().update({ [taskKey]: done, _ck: taskKey, _ckBy: _sessUid() }); }
  async function setAssignment(dayId, slot, name) {
    await R.assignments().update({ [`${dayId}_${slot}`]: name });
  }
  async function setTasks(dayId, slot, items) { await R.tasks(`${dayId}_${slot}`).set({ items }); }
  async function saveAlerts(data)     { await R.alerts().set(data); }
  async function resetChecks()        { await R.checks().set({}); }
  async function newWeek(label, num)  { await R.week().set({ label, num }); await resetChecks(); }

  async function addProduct(p)        { await R.products().add(p); }
  // Familles et Zones V1 : toute modification du classement (famille, zone
  // ou leurs libellés) porte taxAt = heure serveur ; les règles l'exigent
  // pour un article déjà classé (un ancien client, qui ne connaît pas
  // taxAt, ne peut plus réécrire en texte libre la zone d'un article classé).
  async function updateProduct(id, p) {
    const d = Object.assign({}, p);
    if (['familyId', 'category', 'zoneId', 'location'].some(k => k in d)) d.taxAt = FV.serverTimestamp();
    await R.products().doc(id).update(d);
  }
  async function deleteProduct(id)    { await R.products().doc(id).delete(); }

  async function uploadMessageImage(file) {
    if (!storage) throw new Error("Firebase Storage non disponible");
    const mime = file.type || "image/jpeg";
    const extMap = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
    const ext  = extMap[mime] || (file.name || "file").split('.').pop().replace(/[^a-z0-9]/g, '') || "jpg";
    const path = `messages/${uuid()}.${ext}`;
    const ref  = storage.ref(path);
    return await new Promise((resolve, reject) => {
      var done = false;
      var timer = setTimeout(function() {
        if (!done) { done = true; reject(new Error("Upload timeout — connexion trop lente")); }
      }, 30000);

      const task = ref.put(file, { contentType: mime });
      task.on('state_changed',
        snap => {
          const pct = Math.round(snap.bytesTransferred / snap.totalBytes * 100) || 0;
          const btn = document.querySelector(".ann-compose .primary-btn, .compose .primary-btn");
          if (btn) btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${pct}%`;
        },
        err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
        async () => {
          if (!done) {
            done = true;
            clearTimeout(timer);
            resolve(await task.snapshot.ref.getDownloadURL());
          }
        }
      );
    });
  }

  async function sendMessage(data) {
    const doc = { author: data.author, title: data.title, body: data.body || "", ts: firebase.firestore.FieldValue.serverTimestamp() };
    if (data.imageUrl) doc.imageUrl = data.imageUrl;
    await R.messages().add(doc);
  }
  async function deleteMessage(id) {
    const snap = await R.messages().doc(id).get();
    if (snap.exists && snap.data().imageUrl && storage) {
      try { await storage.refFromURL(snap.data().imageUrl).delete(); } catch(e) {}
    }
    await R.messages().doc(id).delete();
  }

  // ── LOT A — PIN ET RÔLES : FONCTIONS SERVEUR UNIQUEMENT ──
  // users_private est fermé aux navigateurs (firestore.rules) : le PIN n'est
  // plus jamais haché ni écrit ici. On transmet le PIN saisi à la fonction
  // serveur (HTTPS), qui le hache (scrypt + sel + clé secrète) et l'enregistre.
  function _callPin(name, data) {
    const fns = window.MX && window.MX.Functions;
    if (!(fns && fns.httpsCallable)) {
      return Promise.reject(Object.assign(new Error("Service d'authentification indisponible."), { code: 'unavailable' }));
    }
    return fns.httpsCallable(name)(data || {}).then(r => (r && r.data) || {});
  }
  // Création d'un utilisateur et correction d'un nom : fonctions serveur,
  // Administrateur uniquement (functions/user-names.js). Le serveur refuse les
  // noms vides ou déjà portés ; aucun navigateur n'écrit « name » dans users.
  // confirmRefs : nombre d'éléments annoncé par le serveur, accepté à l'écran.
  // Sans PIN défini ensuite, le compte ne peut pas se connecter.
  async function addUser(name, confirmRefs)         { return _callPin('createUser', { name, confirmRefs: confirmRefs || null }); }
  async function correctUserName(o)                 { return _callPin('correctUserName', { userId: o.userId, expectedName: o.expectedName, name: o.name, reason: o.reason, confirmRefs: o.confirmRefs || null }); }
  async function updateUser(id, data)               { await R.users().doc(id).update(data); }
  // Réinitialisation du PIN d'un utilisateur (Administrateur, ou responsable
  // pour un technicien) — PIN EN CLAIR transmis au serveur, jamais stocké ici.
  async function updateUserPin(id, pin)             { await _callPin('resetUserPin', { userId: id, pin: String(pin) }); }
  // Changement de SON propre PIN (le PIN actuel est vérifié par le serveur).
  async function changeOwnPin(currentPin, newPin)   { await _callPin('setOwnPin', { currentPin: String(currentPin), newPin: String(newPin) }); }
  // Changement de rôle — Administrateur uniquement ; révoque les sessions.
  async function setUserRole(id, role, roleId)      { return _callPin('setUserRole', { userId: id, role, roleId: roleId || null }); }
  // Fin de session PIN de CET appareil (changement d'utilisateur).
  async function endPinSession()                    { return _callPin('endSession', {}); }
  async function updateUserPlanningOrder(id, order) { await R.users().doc(id).update({ planningOrder: order }); }
  // Suppression : fonction serveur, Administrateur uniquement. Elle retire aussi
  // les accès (sessions ouvertes, appareils push), fermés aux navigateurs.
  async function deleteUser(id)                     { return _callPin('deleteUser', { userId: id }); }
  // Lecture ponctuelle d'un seul utilisateur (pas un listener) — utilisée
  // par auth.js pour revérifier périodiquement qu'une session PIN (custom
  // token) correspond toujours au rôle réellement enregistré côté Firestore
  // (détection d'une révocation/changement de rôle décidé par un
  // admin/responsable pendant que la session est ouverte ailleurs).
  async function getUserSnapshot(id) {
    const snap = await R.users().doc(id).get();
    return snap.exists ? Object.assign({ id: snap.id }, snap.data()) : null;
  }

  async function addLog(data) {
    await R.logs().add({ ...data, ts: firebase.firestore.FieldValue.serverTimestamp() });
  }
  async function createTransfer(data) {
    await R.transfers().add({ ...data, status: "pending", ts: firebase.firestore.FieldValue.serverTimestamp() });
  }
  async function updateTransfer(id, status) {
    await R.transfers().doc(id).update({ status });
  }
  async function cancelTransfer(id) {
    await R.transfers().doc(id).delete();
  }

  async function addMission(data) {
    await R.missions().add({ ...data, done: false, ts: firebase.firestore.FieldValue.serverTimestamp() });
  }
  async function updateMission(id, data) {
    await R.missions().doc(id).update(data);
  }
  async function deleteMission(id) {
    await R.missions().doc(id).delete();
  }

  // Phase C3 : chaque note a un propriétaire (_owners.{clé} = identifiant de
  // session de son auteur technicien) ; _nk désigne la note écrite. Un
  // responsable gère les notes sans en changer le propriétaire.
  async function setNote(key, text) {
    const ref = db.collection("config").doc("notes");
    const tech = !_isManager();
    const uid = _sessUid();
    if (text) {
      const data = { [key]: text, _nk: key };
      if (tech) data._owners = { [key]: uid };
      await ref.set(data, { merge: true });
    } else {
      const snap = await ref.get();
      if (snap.exists) {
        const u = {};
        u[key] = firebase.firestore.FieldValue.delete();
        u._nk = key;
        if (tech) u['_owners.' + key] = uid;
        await ref.update(u);
      }
    }
  }
  async function archiveWeek(data) {
    await db.collection("weekHistory").add({ ...data, archivedAt: firebase.firestore.FieldValue.serverTimestamp() });
  }

  function listenNotes(cb) {
    _unsub.notes = db.collection("config").doc("notes").onSnapshot(snap => {
      cb(snap.exists ? _stripMeta(snap.data(), ['_nk', '_owners']) : {});
    });
    return _unsub.notes;
  }
  function listenHistory(cb) {
    _unsub.history = db.collection("weekHistory").orderBy("archivedAt", "desc").limit(20).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.history;
  }

  function listenPlanning(cb) {
    _unsub.planning = db.collection("config").doc("planning").onSnapshot(snap => {
      cb(snap.exists ? (snap.data().imageUrl || null) : null);
    });
    return _unsub.planning;
  }
  async function uploadPlanningImage(file) {
    if (!storage) throw new Error("Firebase Storage non disponible");
    const { uuid } = window.MX;
    const ref = storage.ref(`planning/${uuid()}.jpg`);
    return await new Promise((resolve, reject) => {
      var done = false;
      var timer = setTimeout(function() {
        if (!done) { done = true; reject(new Error("Upload timeout")); }
      }, 60000);
      const task = ref.put(file, { contentType: "image/jpeg" });
      task.on('state_changed', null,
        err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
        async () => { if (!done) { done = true; clearTimeout(timer); resolve(await task.snapshot.ref.getDownloadURL()); } }
      );
    });
  }
  async function savePlanning(imageUrl) {
    const snap = await db.collection("config").doc("planning").get();
    if (snap.exists && snap.data().imageUrl && storage) {
      try { await storage.refFromURL(snap.data().imageUrl).delete(); } catch(e) {}
    }
    await db.collection("config").doc("planning").set({ imageUrl });
  }
  async function clearPlanning() {
    const snap = await db.collection("config").doc("planning").get();
    if (snap.exists && snap.data().imageUrl && storage) {
      try { await storage.refFromURL(snap.data().imageUrl).delete(); } catch(e) {}
    }
    await db.collection("config").doc("planning").set({ imageUrl: null });
  }

  // Appareil recevant les notifications push. userId (identifiant de la fiche) :
  // propriétaire certain, même si son nom est corrigé ou porté par deux fiches
  // (functions/user-names.js). Vérifié par firestore.rules.
  // Gardé aussi localement : après un rechargement de la page, la déconnexion
  // ne connaissait plus le jeton et laissait l'appareil inscrit à cette personne.
  const _FCM_KEY = 'mx_fcm_token';
  try { window._fcmToken = window._fcmToken || localStorage.getItem(_FCM_KEY) || null; } catch (e) {}
  async function saveFcmToken(token, userName, platform) {
    const cu = window.MX && MX.state && MX.state.currentUser;
    const owner = cu && cu.id && cu.name === userName ? { userId: cu.id } : {};
    await db.collection("fcmTokens").doc(token).set({ token, userName: userName || "", platform: platform || 'unknown', ts: firebase.firestore.FieldValue.serverTimestamp(), ...owner });
    try { localStorage.setItem(_FCM_KEY, token); } catch (e) {}
  }
  async function deleteFcmToken(token) {
    try { if (localStorage.getItem(_FCM_KEY) === token) localStorage.removeItem(_FCM_KEY); } catch (e) {}
    await db.collection("fcmTokens").doc(token).delete();
  }

  async function clearLogs() {
    const snap  = await R.logs().limit(500).get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  // ── RESP PLANNING ──
  function listenRespTasks(cb) {
    _unsub.resp_tasks = R.resp_tasks().orderBy("order").onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.resp_tasks;
  }
  async function addRespTask(data) {
    await R.resp_tasks().add({ ...data, ts: firebase.firestore.FieldValue.serverTimestamp() });
  }
  async function updateRespTask(id, data) {
    await R.resp_tasks().doc(id).update(data);
  }
  async function deleteRespTask(id) {
    await R.resp_tasks().doc(id).delete();
  }

  // ── ANNOUNCEMENTS ──
  const R_ANN = () => db.collection('announcements');
  const FV    = firebase.firestore.FieldValue;

  function listenAnnouncements(cb) {
    _unsub.announcements = R_ANN()
      .orderBy('createdAt', 'desc')
      .limit(100)
      .onSnapshot(snap => {
        cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      });
    return _unsub.announcements;
  }
  async function sendAnnouncement({ type, content, title, tags, authorName, authorRole, imageUrl, imageMime, useNewReactions }) {
    const data = {
      type, content: content || '', authorName, authorRole,
      createdAt: FV.serverTimestamp(),
      pinned: false,
      reactions: useNewReactions
        ? { ok: [], warning: [], wrench: [], attach: [], seen: [] }
        : { '👍': [], '✅': [], '⚠️': [] },
      readBy: [authorName],
      replyCount: 0
    };
    if (title)    data.title = title;
    if (tags && tags.length) data.tags = tags;
    if (imageUrl) { data.imageUrl = imageUrl; if (imageMime) data.imageMime = imageMime; }
    await R_ANN().add(data);
  }
  async function deleteAnnouncement(id) {
    const batch = db.batch();
    const replies = await R_ANN().doc(id).collection('replies').get();
    replies.docs.forEach(d => batch.delete(d.ref));
    const snap = await R_ANN().doc(id).get();
    batch.delete(R_ANN().doc(id));
    await batch.commit();
    if (snap.exists && snap.data().imageUrl && storage) {
      try { await storage.refFromURL(snap.data().imageUrl).delete(); } catch(e) {}
    }
  }
  async function togglePin(id, currentlyPinned) {
    await R_ANN().doc(id).update({ pinned: !currentlyPinned });
  }
  async function toggleReaction(annId, emoji, userName, isActive) {
    const field = 'reactions.' + emoji;
    await R_ANN().doc(annId).update({
      [field]: isActive ? FV.arrayRemove(userName) : FV.arrayUnion(userName)
    });
  }
  async function markReadAnnouncement(annId, userName) {
    await R_ANN().doc(annId).update({ readBy: FV.arrayUnion(userName) });
  }
  function listenReplies(annId, cb) {
    return R_ANN().doc(annId).collection('replies')
      .orderBy('createdAt', 'asc')
      .onSnapshot(snap => {
        cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      });
  }
  async function sendReply({ annId, content, authorName, authorRole }) {
    await R_ANN().doc(annId).collection('replies').add({
      content, authorName, authorRole,
      createdAt: FV.serverTimestamp()
    });
    await R_ANN().doc(annId).update({ replyCount: FV.increment(1) });
  }
  async function deleteReply(annId, replyId) {
    await R_ANN().doc(annId).collection('replies').doc(replyId).delete();
    await R_ANN().doc(annId).update({ replyCount: FV.increment(-1) });
  }

  // ── PRESENCE ──
  function _presenceKey(name) { return (name || "anon").replace(/\s+/g, "_"); }
  function _countActive(snap) {
    const cutoff = Date.now() - 5 * 60 * 1000;
    return snap.docs.filter(d => {
      const ts = d.data().updatedAt;
      if (!ts) return false;
      const ms = ts.toMillis ? ts.toMillis() : ts.seconds * 1000;
      return ms > cutoff;
    }).length;
  }
  async function updatePresence(name) {
    await db.collection("presence").doc(_presenceKey(name)).set(
      { name: name || "Anonyme", updatedAt: FV.serverTimestamp() },
      { merge: true }
    );
  }
  function listenPresence(cb) {
    let _snap = null;
    const _iv = setInterval(() => { if (_snap) cb(_countActive(_snap)); }, 60000);
    const _fn = db.collection("presence").onSnapshot(snap => {
      _snap = snap;
      cb(_countActive(snap));
    });
    _unsub.presence = () => { _fn(); clearInterval(_iv); };
    return _unsub.presence;
  }

  // ── ORDERS ──
  function listenOrders(cb) {
    _unsub.orders = db.collection("orders").orderBy("createdAt", "desc").limit(50).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.orders;
  }
  // Identifiant d'un futur bon (généré localement, sans écriture) : permet de
  // calculer le numéro CMD-AAMMJJ-XXXX AVANT l'enregistrement, et de
  // réessayer un enregistrement échoué avec le MÊME identifiant (aucun
  // doublon de bon).
  function newOrderId() { return db.collection("orders").doc().id; }
  async function addOrder(data, id) {
    if (id) {
      const ref = db.collection("orders").doc(id);
      try {
        await ref.set({ ...data, createdAt: FV.serverTimestamp() });
      } catch (e) {
        // Nouvel essai après un premier enregistrement dont la réponse s'est
        // perdue : le bon existe déjà (un technicien ne peut pas le
        // réécrire — règle orders) → c'est un succès, pas un doublon.
        let snap = null;
        try { snap = await ref.get(); } catch (e2) { /* erreur d'origine conservée */ }
        if (snap && snap.exists && (snap.data() || {}).number === data.number) return { id, already: true };
        throw e;
      }
      return { id };
    }
    return await db.collection("orders").add({ ...data, createdAt: FV.serverTimestamp() });
  }
  async function updateOrderStatus(id, status) {
    await db.collection("orders").doc(id).update({ status });
  }
  async function deleteOrder(id) {
    await db.collection("orders").doc(id).delete();
  }

  // ── STOCK CHECKS (états des lieux hebdomadaires) ──
  // Un seul document par état des lieux (zone + semaine), créé UNIQUEMENT
  // quand l'utilisateur démarre réellement (jamais à l'ouverture de la page).
  // `draftCounts` (map productId -> quantité saisie) est un champ technique
  // ajouté en plus des champs demandés, pour permettre la reprise d'un état
  // des lieux "in_progress" si l'utilisateur quitte avant validation — il
  // est effacé à la validation finale (commitStockCheck).
  function listenStockChecks(cb) {
    _unsub.stock_checks = db.collection("stock_checks").orderBy("createdAt", "desc").limit(100).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.stock_checks;
  }
  async function createStockCheck(data) {
    const ref = await db.collection("stock_checks").add({
      ...data,
      status: "in_progress",
      createdAt: FV.serverTimestamp(),
      updatedAt: FV.serverTimestamp()
    });
    return ref.id;
  }
  async function saveStockCheckDraft(id, draftCounts) {
    await db.collection("stock_checks").doc(id).update({ draftCounts, updatedAt: FV.serverTimestamp() });
  }
  async function cancelStockCheck(id) {
    await db.collection("stock_checks").doc(id).update({ status: "cancelled", updatedAt: FV.serverTimestamp() });
  }
  // Validation finale d'un état des lieux — CÔTÉ SERVEUR (fonction
  // commitStockCheck, functions/stock-check.js). Le navigateur ne transmet
  // que les quantités comptées par produit ; le serveur vérifie la session,
  // l'état des lieux (en cours), l'appartenance de chaque ligne à la zone,
  // relit les quantités actuelles, puis écrit lignes, quantités, mouvements
  // « inventaire » et clôture de façon atomique (correctifs F1/F2/F3 : ces
  // écritures sont refusées au navigateur par firestore.rules).
  // items : [{ productId, countedQty, ... }] (format historique d'orders.js).
  async function commitStockCheck(id, items) {
    const fns = window.MX && window.MX.Functions;
    if (!(fns && fns.httpsCallable)) throw Object.assign(new Error('Service de validation indisponible.'), { code: 'unavailable' });
    const counts = {};
    (items || []).forEach(function (it) { if (it && it.productId) counts[it.productId] = it.countedQty; });
    const r = await fns.httpsCallable('commitStockCheck')({ checkId: id, counts: counts });
    return (r && r.data) || {};
  }
  // Reprise d'une validation interrompue (grand inventaire) : uniquement
  // l'identifiant d'exécution — le serveur réutilise la saisie qu'il a
  // enregistrée, jamais une nouvelle saisie du navigateur.
  async function resumeStockCheck(id, runId) {
    const fns = window.MX && window.MX.Functions;
    if (!(fns && fns.httpsCallable)) throw Object.assign(new Error('Service de validation indisponible.'), { code: 'unavailable' });
    const r = await fns.httpsCallable('commitStockCheck')({ checkId: id, resumeRunId: runId });
    return (r && r.data) || {};
  }
  // ── STOCK — MOUVEMENTS (ajout / retrait / correction) ──
  // Auteur du mouvement : userId = identifiant de la fiche users (= claim
  // userId de la session PIN, vérifié par firestore.rules) ; administrateur
  // e-mail → userId vide et nom d'affichage sans adresse e-mail
  // (StockCore.adminDisplayName : displayName ou « Administrateur »).
  function _stockActor() {
    const st = (window.MX && window.MX.state) || {};
    if (st.currentUser) return { name: st.currentUser.name || '', userId: st.currentUser.id || '' };
    if (st.adminUser) {
      const SC = window.MX && window.MX.StockCore;
      return { name: SC && SC.adminDisplayName ? SC.adminDisplayName(st.adminUser) : 'Administrateur', userId: '' };
    }
    return { name: '', userId: '' };
  }
  // Transaction : relit la quantité ACTUELLE du produit, recalcule le
  // mouvement dessus (jamais sur une valeur affichée périmée), puis écrit
  // dans la même opération atomique le produit ET le mouvement. Deux
  // saisies simultanées ne peuvent donc pas s'écraser : Firestore rejoue
  // la seconde sur la quantité laissée par la première.
  // Retour : le mouvement réellement appliqué { type, qtyBefore, qtyAfter, delta }.
  // expectedBefore (facultatif) : quantité affichée à l'utilisateur au moment
  // où il a confirmé. Si la quantité réelle a changé entre-temps (autre
  // saisie), RIEN n'est écrit et l'erreur code 'stock/changed' porte la
  // quantité actuelle — l'interface la réaffiche et demande de reconfirmer.
  // opts.movId (facultatif) : identifiant STABLE du mouvement (réception de
  // bon de commande). S'il existe déjà, rien n'est écrit et le mouvement
  // existant est renvoyé avec skipped: true — une reprise ne crée jamais de
  // doublon. (stock_movements est en ajout seul : les règles refusent de
  // toute façon de réécrire un mouvement existant.)
  async function applyStockMovement(productId, type, value, reason, expectedBefore, opts) {
    const SC = window.MX && window.MX.StockCore;
    if (!SC) throw new Error('Module stock indisponible.');
    const actor = _stockActor();
    const pRef = db.collection("products").doc(productId);
    const movId = opts && opts.movId;
    const mRef = movId ? db.collection("stock_movements").doc(movId) : db.collection("stock_movements").doc();
    return db.runTransaction(async function (tx) {
      const snap = await tx.get(pRef);
      if (movId) {
        const ms = await tx.get(mRef);
        if (ms.exists) {
          const d = ms.data() || {};
          return { ok: true, skipped: true, type: d.type, qtyBefore: d.qtyBefore, qtyAfter: d.qtyAfter, delta: d.delta };
        }
      }
      if (!snap.exists) throw Object.assign(new Error('Article introuvable (supprimé ?).'), { code: 'stock/missing' });
      const p = Object.assign({ id: productId }, snap.data());
      if (typeof expectedBefore === 'number' && SC.toQty(p.qty) !== expectedBefore) {
        throw Object.assign(new Error('La quantité a changé entre-temps : stock actuel ' + SC.toQty(p.qty) + '. Vérifiez puis confirmez à nouveau.'),
          { code: 'stock/changed', current: SC.toQty(p.qty) });
      }
      const m = SC.compute(type, p.qty, value);
      if (!m.ok) throw new Error(m.error);
      const doc = SC.movementDoc(p, m, actor, { reason: reason });
      tx.update(pRef, { qty: m.qtyAfter, lastMovementId: mRef.id, lastMovementAt: FV.serverTimestamp() });
      tx.set(mRef, Object.assign(doc, { at: FV.serverTimestamp() }));
      return m;
    });
  }
  // Création d'un article (responsable) avec sa quantité initiale : le
  // produit et, si qty > 0, le mouvement « correction » 0 → qty sont écrits
  // dans le MÊME lot atomique.
  async function createProductWithStock(data, qty) {
    const pRef = db.collection("products").doc();
    const q = Math.max(0, parseInt(qty, 10) || 0);
    const batch = db.batch();
    const prod = Object.assign({}, data, { qty: q });
    // Familles et Zones V1 : l'application pose toujours une zone principale
    // — « À définir » si aucune n'est choisie ; zone système créée si
    // absente. (Les règles tolèrent une création sans zone : anciens clients.)
    const T = window.MX && window.MX.StockTaxonomy;
    if (T && !prod.zoneId) { prod.zoneId = T.ZONE_UNDEF_ID; if (!prod.location) prod.location = T.ZONE_UNDEF_NAME; }
    if (T && prod.zoneId === T.ZONE_UNDEF_ID) await ensureUndefZone();
    if (q > 0) {
      const mRef = db.collection("stock_movements").doc();
      const actor = _stockActor();
      prod.lastMovementId = mRef.id;
      prod.lastMovementAt = FV.serverTimestamp();
      batch.set(mRef, {
        productId: pRef.id, productName: String(prod.name || ''), location: String(prod.location || ''),
        ...(prod.zoneId ? { zoneId: String(prod.zoneId) } : {}),
        type: 'correction', qtyBefore: 0, qtyAfter: q, delta: q, reason: "Création de l'article",
        byName: actor.name, byUserId: actor.userId, at: FV.serverTimestamp()
      });
    }
    batch.set(pRef, prod);
    await batch.commit();
    return pRef.id;
  }
  // ── RÉCEPTION D'UN BON DE COMMANDE (responsables / administrateurs) ──
  // Trois étapes, chacune rejouable sans effet en double :
  //   1. startOrderReceipt : transaction sur le bon → receiving = { n, lines }
  //      (n = numéro de réception, lines = quantités RÉELLEMENT reçues saisies).
  //      Modification d'un bon = responsable/admin (règle orders) : un
  //      technicien est refusé PAR LE SERVEUR avant toute écriture de stock.
  //      Une réception déjà en cours (autre appareil, interruption) est
  //      reprise telle quelle — ses quantités enregistrées font foi.
  //   2. une entrée de stock par ligne, identifiant STABLE
  //      rcv-<bon>-<n>-<article> : déjà présente → sautée (aucun doublon).
  //   3. finishOrderReceipt : transaction qui RELIT chaque mouvement attendu ;
  //      ne clôt la réception que si toutes les lignes sont passées (ou
  //      l'article a été supprimé) ; receipts[] += { n, lines réellement
  //      appliquées, skipped }, receiving = null. Les champs historiques du
  //      bon (number, items, user, supplier…) ne sont jamais réécrits.
  function _receiptLinesClean(lines) {
    const SC = window.MX.StockCore, out = {};
    Object.keys(lines || {}).forEach(function (pid) {
      const q = SC.parseInput(lines[pid]);
      if (q !== null && q > 0) out[pid] = q;
    });
    return out;
  }
  async function startOrderReceipt(orderId, lines) {
    const SC = window.MX && window.MX.StockCore;
    const actor = _stockActor();
    const oRef = db.collection("orders").doc(orderId);
    return db.runTransaction(async function (tx) {
      const s = await tx.get(oRef);
      if (!s.exists) throw Object.assign(new Error('Bon de commande introuvable.'), { code: 'order/missing' });
      const o = s.data() || {};
      if (o.receiving && parseInt(o.receiving.n, 10) >= 1) {
        return { n: parseInt(o.receiving.n, 10), lines: o.receiving.lines || {}, resumed: true };
      }
      if (o.status === 'received') throw Object.assign(new Error('Ce bon est déjà clôturé (reçu).'), { code: 'order/closed' });
      const clean = _receiptLinesClean(lines);
      if (!Object.keys(clean).length) throw Object.assign(new Error('Saisissez au moins une quantité reçue.'), { code: 'order/empty' });
      for (const pid of Object.keys(clean)) {
        if (!SC.receiptMovementId(orderId, 1, pid)) throw Object.assign(new Error('Identifiant d\'article incompatible : ' + pid), { code: 'order/badid' });
      }
      const n = SC.nextReceiptNo(o);
      tx.update(oRef, { receiving: { n: n, lines: clean, by: actor.name, byUserId: actor.userId, startedAt: new Date().toISOString() } });
      return { n: n, lines: clean, resumed: false };
    });
  }
  async function finishOrderReceipt(orderId, n, closeOrder) {
    const SC = window.MX.StockCore;
    const actor = _stockActor();
    const oRef = db.collection("orders").doc(orderId);
    return db.runTransaction(async function (tx) {
      const s = await tx.get(oRef);
      if (!s.exists) throw Object.assign(new Error('Bon de commande introuvable.'), { code: 'order/missing' });
      const o = s.data() || {};
      const rc = o.receiving;
      if (!rc || parseInt(rc.n, 10) !== n) return { already: true };
      const pids = Object.keys(rc.lines || {});
      const done = {}, skipped = [], pending = [];
      for (const pid of pids) {
        const ms = await tx.get(db.collection("stock_movements").doc(SC.receiptMovementId(orderId, n, pid)));
        if (ms.exists) { done[pid] = SC.toQty((ms.data() || {}).delta); continue; }
        const ps = await tx.get(db.collection("products").doc(pid));
        if (!ps.exists) skipped.push(pid); else pending.push(pid);
      }
      if (pending.length) throw Object.assign(new Error('Réception incomplète : ' + pending.length + ' ligne(s) non enregistrée(s).'), { code: 'order/incomplete', pending: pending });
      const receipt = { n: n, kind: 'physical', lines: done, skipped: skipped, by: actor.name, byUserId: actor.userId, at: new Date().toISOString() };
      const upd = { receipts: (Array.isArray(o.receipts) ? o.receipts : []).concat([receipt]), receiving: null, lastReceiptAt: FV.serverTimestamp() };
      if (closeOrder) upd.status = 'received';
      tx.update(oRef, upd);
      return { n: n, done: done, skipped: skipped, closed: !!closeOrder };
    });
  }
  // Orchestration complète (ou reprise : lines = null → quantités déjà
  // enregistrées dans receiving). onProgress(i, total, pid, état).
  // Retour : { n, done, skipped, failed: [{ pid, message }], finished }.
  // finished = false → la réception reste « en cours » (bandeau de reprise).
  async function receiveOrder(orderId, lines, closeOrder, number, onProgress) {
    const SC = window.MX.StockCore;
    const st = await startOrderReceipt(orderId, lines);
    const pids = Object.keys(st.lines);
    const reason = SC.reasonText('Réception', (number || '') + (st.n > 1 ? ' (réception n° ' + st.n + ')' : ''));
    const missing = [];
    let todo = pids.slice(), failed = [], retried = 0;
    // Jusqu'à 3 passages : une ligne en échec (réseau, conflit de transaction
    // avec un autre appareil qui reprend la même réception) est rejouée —
    // sans risque, son identifiant est stable (déjà passée → sautée).
    for (let pass = 0; pass < 3 && todo.length; pass++) {
      if (pass > 0) retried += todo.length;
      failed = [];
      for (let i = 0; i < todo.length; i++) {
        const pid = todo[i];
        try {
          await applyStockMovement(pid, 'ajout', SC.toQty(st.lines[pid]), reason, undefined, { movId: SC.receiptMovementId(orderId, st.n, pid) });
          if (onProgress) onProgress(pids.indexOf(pid) + 1, pids.length, pid, 'ok');
        } catch (e) {
          if (e && e.code === 'stock/missing') { missing.push(pid); if (onProgress) onProgress(pids.indexOf(pid) + 1, pids.length, pid, 'missing'); continue; }
          failed.push({ pid: pid, message: (e && e.message) || String(e), code: (e && e.code) || '' });
          if (onProgress) onProgress(pids.indexOf(pid) + 1, pids.length, pid, 'failed');
        }
      }
      todo = failed.map(f => f.pid);
    }
    if (failed.length) {
      // Terminée entre-temps par un autre appareil ? (la clôture relit chaque
      // mouvement : elle n'a pu réussir que si toutes les lignes sont passées)
      try {
        const os = await db.collection("orders").doc(orderId).get();
        const o = os.exists ? (os.data() || {}) : {};
        const rc = o.receiving;
        if (!(rc && parseInt(rc.n, 10) === st.n) && (o.receipts || []).some(r => r && parseInt(r.n, 10) === st.n)) {
          return { n: st.n, resumed: st.resumed, failed: [], missing: missing, finished: true, done: {}, skipped: [], already: true, retried: retried };
        }
      } catch (e) { /* échec d'origine conservé ci-dessous */ }
      return { n: st.n, resumed: st.resumed, failed: failed, missing: missing, finished: false, retried: retried };
    }
    const fin = await finishOrderReceipt(orderId, st.n, closeOrder);
    return { n: st.n, resumed: st.resumed, failed: [], missing: missing, finished: true, done: fin.done || {}, skipped: fin.skipped || [], already: !!fin.already, retried: retried };
  }
  // Clôture ADMINISTRATIVE d'un ancien bon (responsable) : statut « reçu »
  // SANS aucun mouvement de stock. Tracée comme telle (kind administrative,
  // closedWithoutStock) — distincte d'une réception physique.
  async function closeOrderWithoutStock(orderId) {
    const SC = window.MX.StockCore;
    const actor = _stockActor();
    const oRef = db.collection("orders").doc(orderId);
    return db.runTransaction(async function (tx) {
      const s = await tx.get(oRef);
      if (!s.exists) throw Object.assign(new Error('Bon de commande introuvable.'), { code: 'order/missing' });
      const o = s.data() || {};
      if (o.receiving) throw Object.assign(new Error('Une réception est en cours sur ce bon : reprenez-la d\'abord.'), { code: 'order/receiving' });
      if (o.status === 'received') return { already: true };
      const receipt = { n: SC.nextReceiptNo(o), kind: 'administrative', lines: {}, skipped: [], by: actor.name, byUserId: actor.userId, at: new Date().toISOString() };
      tx.update(oRef, { status: 'received', closedWithoutStock: true, receipts: (Array.isArray(o.receipts) ? o.receipts : []).concat([receipt]), lastReceiptAt: FV.serverTimestamp() });
      return { closed: true };
    });
  }
  // Derniers mouvements (tous produits, ou un seul produit — ce dernier cas
  // utilise l'index composite stock_movements(productId, at desc) déclaré
  // dans firestore.indexes.json).
  function _stockMovementsQuery(productId, max) {
    let q = db.collection("stock_movements");
    if (productId) q = q.where('productId', '==', productId);
    return q.orderBy('at', 'desc').limit(max || 50);
  }
  function listenStockMovements(cb, productId, max) {
    return _stockMovementsQuery(productId, max).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('stock_movements'));
  }
  async function getStockMovements(productId, max) {
    const snap = await _stockMovementsQuery(productId, max).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  function getStockCheckItems(id) {
    return db.collection("stock_checks").doc(id).collection("items").get()
      .then(snap => snap.docs.map(d => ({ id: d.id, ...d.data() })));
  }

  // ── STOCK — FAMILLES ET ZONES (V1) ──
  // Référentiels stock_families / stock_zones (lecture libre comme products,
  // écriture responsable / administrateur — firestore.rules). Logique pure et
  // identifiants : assets/js/utils/stock-taxonomy.js (MX.StockTaxonomy).
  // AUCUNE fonction ci-dessous n'écrit une quantité : seuls les champs
  // PRODUCT_TAX_FIELDS des articles sont modifiés.
  const _TAXC = { family: "stock_families", zone: "stock_zones" };
  function _tax() {
    const T = window.MX && window.MX.StockTaxonomy;
    if (!T) throw new Error('Module familles et zones indisponible.');
    return T;
  }
  // Auteur enregistré sur les familles / zones (updatedBy, lisible par toute
  // session de l'application) : JAMAIS d'adresse e-mail. Session PIN → nom
  // d'affichage (« Utilisateur » s'il ressemble à une adresse e-mail) ;
  // Administrateur (connexion par e-mail) → « Administrateur ».
  // (_stockActor, utilisé par les mouvements / commandes, est inchangé.)
  function _taxActorName() {
    const st = (window.MX && window.MX.state) || {};
    const n = st.currentUser ? String(st.currentUser.name || '') : (st.adminUser ? 'Administrateur' : '');
    return (/@/.test(n) ? 'Utilisateur' : n).slice(0, 120);
  }
  function _listenTax(kind, cb) {
    const col = _TAXC[kind];
    _unsub[col] = db.collection(col).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError(col));
    return _unsub[col];
  }
  function listenStockFamilies(cb) { return _listenTax('family', cb); }
  function listenStockZones(cb)    { return _listenTax('zone', cb); }
  function _taxDoc(kind, id, data) {
    const T = _tax();
    return kind === 'zone' ? T.zoneDoc(data, id) : T.familyDoc(data);
  }
  // Champs d'article filtrés (liste blanche) : jamais qty ni autre champ.
  function _taxSet(set) {
    const T = _tax(), out = {};
    Object.keys(set || {}).forEach(k => { if (T.PRODUCT_TAX_FIELDS.indexOf(k) >= 0) out[k] = set[k]; });
    return out;
  }
  // Création : identifiant fourni (stock-taxonomy.newId). Transaction : une
  // fiche existante n'est jamais écrasée.
  async function createStockRef(kind, id, data) {
    const T = _tax();
    if (!_TAXC[kind] || !T.idOk(id)) throw new Error('Identifiant invalide.');
    const ref = db.collection(_TAXC[kind]).doc(id);
    await db.runTransaction(async tx => {
      const s = await tx.get(ref);
      if (s.exists) throw Object.assign(new Error('Cette fiche existe déjà.'), { code: 'stock/exists' });
      tx.set(ref, Object.assign(_taxDoc(kind, id, data), { createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), updatedBy: _taxActorName() }));
    });
    return id;
  }
  // Inventaires en cours (lecture SERVEUR, sans cache ni limite de liste) :
  // leur périmètre ne doit jamais bouger pendant le comptage (revue I1).
  async function _activeStockChecks() {
    const T = _tax();
    const snap = await db.collection("stock_checks").where("status", "in", T.ACTIVE_CHECK_STATUSES).get({ source: "server" });
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
  // Conflits avec un inventaire en cours pour des mises à jour [{ id, set }]
  // (articles de l'état local). [] = aucun.
  async function checkTaxConflicts(updates) {
    const T = _tax();
    if (!(updates || []).length) return [];
    const prods = (window.MX && window.MX.state && window.MX.state.products) || [];
    return T.checkConflicts(await _activeStockChecks(), prods, updates);
  }
  function _checkConflictError(conf) {
    return Object.assign(new Error(_tax().checkConflictMessage(conf)), { code: 'stock/check-in-progress', conflicts: conf });
  }
  // Erreurs « réseau / session » : on s'arrête (reprise plus tard) ; toute
  // autre erreur d'un lot → le lot est coupé en deux jusqu'à isoler le ou
  // les articles refusés, signalés par leur nom, sans bloquer les autres.
  const _TAX_STOP = ['unavailable', 'deadline-exceeded', 'cancelled', 'resource-exhausted', 'unauthenticated', 'failed-precondition', 'stock/check-in-progress'];
  // Applique des mises à jour d'articles [{ id, name?, set }] par
  // transactions de `size` articles. Chaque article est RELU (lectures en
  // parallèle), sauté s'il a été supprimé ; `guard(p, set)` (facultatif)
  // réduit ou annule l'écriture d'après l'état actuel. Avant chaque lot,
  // les inventaires en cours sont relus sur le serveur : un lot qui ferait
  // entrer ou sortir un article d'un inventaire en cours est refusé
  // (code stock/check-in-progress) — rien n'est écrit pour ce lot.
  // Seuls les champs PRODUCT_TAX_FIELDS (+ taxAt) sont écrits : jamais une
  // quantité. onProgress(fait, total).
  // Retour { updated, skipped, failed (non écrits), rejected [{ id, name,
  // error }], error (arrêt) }.
  async function _applyProductTaxUpdates(updates, opts) {
    const T = _tax(), o = opts || {};
    const list = updates || [], total = list.length;
    let updated = 0, skipped = 0, done = 0;
    const rejected = [];
    const runPart = (part, checks) => db.runTransaction(async tx => {
      const refs = part.map(u => db.collection("products").doc(u.id));
      const snaps = await Promise.all(refs.map(r => tx.get(r)));
      const plans = [];
      let sk = 0;
      snaps.forEach((s, i) => {
        if (!s.exists) { sk++; return; }
        let set = _taxSet(part[i].set);
        if (o.guard) set = o.guard(s.data() || {}, set) || {};
        if (!Object.keys(set).length) { sk++; return; }
        plans.push({ ref: refs[i], id: part[i].id, before: Object.assign({ id: part[i].id }, s.data()), set });
      });
      if (checks && checks.length) {
        const conf = T.checkConflicts(checks, plans.map(x => x.before), plans.map(x => ({ id: x.id, set: x.set })));
        if (conf.length) throw _checkConflictError(conf);
      }
      plans.forEach(x => tx.update(x.ref, Object.assign({}, x.set, { taxAt: FV.serverTimestamp() })));
      return { up: plans.length, sk };
    });
    let streak = 0;   // refus consécutifs sans aucun succès (erreur générale)
    const attempt = async (part, checks) => {
      try {
        const r = await runPart(part, checks);
        updated += r.up; skipped += r.sk; streak = 0;
        return null;
      } catch (e) {
        const code = String((e && e.code) || '');
        if (_TAX_STOP.indexOf(code) >= 0) return e;
        if (part.length === 1) {
          rejected.push({ id: part[0].id, name: String(part[0].name || ''), error: code || String((e && e.message) || e) });
          streak++;
          return streak >= 8 && !updated ? e : null;
        }
        const mid = Math.ceil(part.length / 2);
        const e1 = await attempt(part.slice(0, mid), checks);
        if (e1) return e1;
        return attempt(part.slice(mid), checks);
      }
    };
    for (const part of T.chunk(list, o.size || 150)) {
      let checks = null, err = null;
      if (o.checkGuard !== false) {
        try { checks = await _activeStockChecks(); } catch (e) { err = e; }
      }
      if (!err) err = await attempt(part, checks);
      if (err) return { updated, skipped, failed: total - updated - skipped, rejected, error: err };
      done += part.length;
      if (o.onProgress) o.onProgress(done, total);
    }
    // Tous refusés (ex. droits insuffisants) : c'est une erreur, pas un succès.
    const error = (!updated && rejected.length && rejected.length === total - skipped)
      ? Object.assign(new Error(rejected[0].error), { code: rejected[0].error }) : null;
    return { updated, skipped, failed: total - updated - skipped, rejected, error };
  }
  // Modification d'une fiche (nom, couleur, ordre, archivage…). Renommage :
  // le nouveau nom est recopié sur les articles rattachés (libellé affiché
  // par l'historique, les bons et l'export) — la fiche d'abord, puis les
  // articles ; une interruption ne laisse que des libellés à rafraîchir
  // (relancer la même modification les termine).
  // `data` = fiche COMPLÈTE (fiche actuelle + modifications) : ordre, état
  // et nom sont toujours réécrits.
  async function updateStockRef(kind, id, data, products) {
    const T = _tax();
    if (!_TAXC[kind] || !T.idOk(id)) throw new Error('Identifiant invalide.');
    const ref = db.collection(_TAXC[kind]).doc(id);
    const doc = _taxDoc(kind, id, data);
    if (kind === 'zone' && !doc.description) doc.description = FV.delete();
    if (kind === 'family') { if (!doc.color) doc.color = FV.delete(); if (!doc.icon) doc.icon = FV.delete(); }
    const ups = T.renameUpdates(products || [], kind, id, data.name);
    // Renommage : refusé AVANT toute écriture si un inventaire en cours
    // compte encore ces articles par leur ancien libellé (revue I1).
    if (ups.length) { const conf = await checkTaxConflicts(ups); if (conf.length) throw _checkConflictError(conf); }
    await ref.update(Object.assign(doc, { updatedAt: FV.serverTimestamp(), updatedBy: _taxActorName() }));
    if (!ups.length) return { updated: 0, skipped: 0, failed: 0, rejected: [], error: null };
    const label = kind === 'zone' ? 'location' : 'category', idField = kind === 'zone' ? 'zoneId' : 'familyId';
    return _applyProductTaxUpdates(ups, { guard: (p, set) => (p[idField] === id ? set : (delete set[label], set)) });
  }
  // Déplacement groupé (famille et/ou zone) : updates de
  // stock-taxonomy.bulkMoveUpdates. Quantités jamais touchées.
  async function moveProductsTax(updates, onProgress) {
    return _applyProductTaxUpdates(updates, { onProgress });
  }
  // Zone système « À définir » créée si absente (transaction, sans écraser).
  async function ensureUndefZone() {
    const T = _tax();
    const ref = db.collection("stock_zones").doc(T.ZONE_UNDEF_ID);
    await db.runTransaction(async tx => {
      const s = await tx.get(ref);
      if (s.exists) return;
      tx.set(ref, Object.assign(T.zoneDoc(T.undefZone(), T.ZONE_UNDEF_ID), { createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), updatedBy: _taxActorName() }));
    });
  }
  // Assistant de migration : applique le plan VALIDÉ dans l'aperçu
  // (stock-taxonomy.buildPlan). 1. Référentiels manquants (transaction :
  // jamais d'écrasement) ; 2. articles par lots de 150, chacun relu : un
  // article classé entre-temps garde son classement, un ancien libellé déjà
  // sauvegardé n'est jamais remplacé. Rejouable sans effet en double.
  async function applyStockTaxonomyPlan(plan, onProgress) {
    const T = _tax();
    if (!plan || !plan.ok) throw new Error('Plan de migration invalide.');
    // Inventaire en cours touché : refus AVANT toute écriture (revue I1).
    const conf0 = await checkTaxConflicts(plan.updates || []);
    if (conf0.length) throw _checkConflictError(conf0);
    const refs = []
      .concat((plan.createFamilies || []).map(f => ({ kind: 'family', id: f.id, data: f })))
      .concat((plan.createZones || []).map(z => ({ kind: 'zone', id: z.id, data: z })))
      .concat((plan.reactivate || []).map(r => ({ kind: r.kind, id: r.id, reactivate: true })));
    let created = 0, reactivated = 0;
    for (const part of T.chunk(refs, 100)) {
      created += await db.runTransaction(async tx => {
        const items = part.map(r => ({ r, ref: db.collection(_TAXC[r.kind]).doc(r.id) }));
        const snaps = await Promise.all(items.map(it => tx.get(it.ref)));
        let n = 0, ra = 0;
        items.forEach((it, i) => {
          if (it.r.reactivate) {
            // Fiche archivée choisie dans l'aperçu : réactivée (rien d'autre).
            if (snaps[i].exists && (snaps[i].data() || {}).active === false) { tx.update(it.ref, { active: true, updatedAt: FV.serverTimestamp(), updatedBy: _taxActorName() }); ra++; }
            return;
          }
          if (snaps[i].exists) return;
          tx.set(it.ref, Object.assign(_taxDoc(it.r.kind, it.r.id, it.r.data), { createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), updatedBy: _taxActorName() }));
          n++;
        });
        reactivated += ra;
        return n;
      });
    }
    if (onProgress) onProgress(0, (plan.updates || []).length);
    const res = await _applyProductTaxUpdates(plan.updates || [], {
      onProgress,
      guard: (p, set) => {
        const s = Object.assign({}, set);
        if (p.familyId) { delete s.familyId; delete s.category; delete s.legacyCategory; }
        if (p.zoneId)   { delete s.zoneId; delete s.location; delete s.legacyLocation; }
        if (p.legacyCategory) delete s.legacyCategory;
        if (p.legacyLocation) delete s.legacyLocation;
        return s;
      },
    });
    return Object.assign({ created, reactivated }, res);
  }

  // ── REWARDS ──
  const R_RULES  = () => db.collection('rewards_rules');
  const R_GRADES = () => db.collection('rewards_grades');
  const R_ITEMS  = () => db.collection('rewards_items');
  const R_RHIST  = () => db.collection('rewards_history');
  const R_RUSERS = () => db.collection('rewards_users');

  function listenRewardsRules(cb) {
    _unsub.rewards_rules = R_RULES().orderBy('points').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.rewards_rules;
  }
  function listenRewardsGrades(cb) {
    _unsub.rewards_grades = R_GRADES().orderBy('minPoints').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.rewards_grades;
  }
  function listenRewardsItems(cb) {
    _unsub.rewards_items = R_ITEMS().orderBy('cost').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.rewards_items;
  }
  function listenRewardsHistory(cb) {
    _unsub.rewards_history = R_RHIST().orderBy('ts', 'desc').limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.rewards_history;
  }
  function listenRewardsUsers(cb) {
    _unsub.rewards_users = R_RUSERS().onSnapshot(snap => {
      const map = {};
      snap.docs.forEach(d => { map[d.id] = d.data(); });
      cb(map);
    });
    return _unsub.rewards_users;
  }

  async function addRewardsRule(data)        { await R_RULES().add(data); }
  async function updateRewardsRule(id, data) { await R_RULES().doc(id).update(data); }
  async function deleteRewardsRule(id)       { await R_RULES().doc(id).delete(); }

  async function addRewardsGrade(data)        { await R_GRADES().add(data); }
  async function updateRewardsGrade(id, data) { await R_GRADES().doc(id).update(data); }
  async function deleteRewardsGrade(id)       { await R_GRADES().doc(id).delete(); }

  async function addRewardsItem(data)        { await R_ITEMS().add(data); }
  async function updateRewardsItem(id, data) { await R_ITEMS().doc(id).update(data); }
  async function deleteRewardsItem(id)       { await R_ITEMS().doc(id).delete(); }

  async function awardPoints(userId, userName, event, points, description) {
    const batch = db.batch();
    batch.set(R_RHIST().doc(), { userId, userName, event, points, description, ts: FV.serverTimestamp() });
    batch.set(R_RUSERS().doc(userId), { points: FV.increment(points), lastActivity: FV.serverTimestamp() }, { merge: true });
    await batch.commit();
  }

  async function spendPoints(userId, userName, event, points, description) {
    const snap = await R_RUSERS().doc(userId).get();
    const current = snap.exists ? (snap.data().points || 0) : 0;
    if (current < points) throw new Error('not_enough');
    const batch = db.batch();
    batch.set(R_RHIST().doc(), { userId, userName, event, points: -points, description, ts: FV.serverTimestamp() });
    batch.set(R_RUSERS().doc(userId), { points: FV.increment(-points), lastActivity: FV.serverTimestamp() }, { merge: true });
    await batch.commit();
  }

  const _DEFAULT_GRADES = [
    { name: 'Recrue',         minPoints: 0,    icon: '🔩', color: '#6B7280' },
    { name: 'Opérateur',      minPoints: 50,   icon: '🔧', color: '#3B82F6' },
    { name: 'Bronze',         minPoints: 100,  icon: '🥉', color: '#92400E' },
    { name: 'Argent',         minPoints: 250,  icon: '🥈', color: '#9CA3AF' },
    { name: 'Or',             minPoints: 500,  icon: '🥇', color: '#D97706' },
    { name: 'Platine',        minPoints: 1000, icon: '💎', color: '#8B5CF6' },
    { name: 'Expert',         minPoints: 2000, icon: '🛡️', color: '#EC4899' },
    { name: 'Maître Maintix', minPoints: 5000, icon: '🏆', color: '#EF4444' }
  ];
  const _DEFAULT_RULES = [
    { label: 'Prendre la permanence',         event: 'permanence',       points: 1,  icon: 'fa-shield',           active: true },
    { label: 'Tâche terminée',                event: 'task_done',        points: 1,  icon: 'fa-check',            active: true },
    { label: 'Intervention terminée',         event: 'mission_done',     points: 3,  icon: 'fa-flag-checkered',   active: true },
    { label: 'Intervention urgente',          event: 'mission_urgent',   points: 5,  icon: 'fa-bolt',             active: true },
    { label: 'Zéro tâche en retard semaine',  event: 'no_late',          points: 10, icon: 'fa-calendar-check',   active: true },
    { label: 'Stock mis à jour',              event: 'stock_update',     points: 2,  icon: 'fa-box',              active: true },
    { label: 'Proposition d\'amélioration',   event: 'suggestion',       points: 5,  icon: 'fa-lightbulb',        active: true },
    { label: 'Mission bloquée résolue',       event: 'mission_resolved', points: 3,  icon: 'fa-check-double',     active: true }
  ];

  async function initRewardsDefaults() {
    const snap = await R_GRADES().limit(1).get();
    if (!snap.empty) return;
    const batch = db.batch();
    _DEFAULT_GRADES.forEach(g => batch.set(R_GRADES().doc(), g));
    _DEFAULT_RULES.forEach(r => batch.set(R_RULES().doc(), r));
    await batch.commit();
  }

  async function resetRewardsDefaults() {
    const [gradesSnap, rulesSnap] = await Promise.all([R_GRADES().get(), R_RULES().get()]);
    const batch = db.batch();
    gradesSnap.docs.forEach(d => batch.delete(d.ref));
    rulesSnap.docs.forEach(d => batch.delete(d.ref));
    _DEFAULT_GRADES.forEach(g => batch.set(R_GRADES().doc(), g));
    _DEFAULT_RULES.forEach(r => batch.set(R_RULES().doc(), r));
    await batch.commit();
  }

  // ── GAMES ──
  const R_GSCORES = () => db.collection('games_scores');
  const R_GACHIEV = () => db.collection('games_achievements');
  const R_GQUEST  = () => db.collection('games_questions');

  function listenGameScores(cb) {
    _unsub.game_scores = R_GSCORES().orderBy('ts', 'desc').limit(500).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.game_scores;
  }
  function listenGameAchievements(cb) {
    _unsub.game_achievements = R_GACHIEV().onSnapshot(snap => {
      const map = {};
      snap.docs.forEach(d => {
        const data = d.data();
        if (!map[data.userId]) map[data.userId] = {};
        map[data.userId][data.achievementId] = { ...data, id: d.id };
      });
      cb(map);
    });
    return _unsub.game_achievements;
  }
  function listenGameQuestions(cb) {
    _unsub.game_questions = R_GQUEST().orderBy('category').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.game_questions;
  }

  async function saveGameScore(data) {
    await R_GSCORES().add({ ...data, ts: FV.serverTimestamp() });
  }
  async function saveGameAchievement(data) {
    await R_GACHIEV().add({ ...data, ts: FV.serverTimestamp() });
  }
  async function addGameQuestion(data)        { await R_GQUEST().add(data); }
  async function updateGameQuestion(id, data) { await R_GQUEST().doc(id).update(data); }
  async function deleteGameQuestion(id)       { await R_GQUEST().doc(id).delete(); }

  async function resetGameScores() {
    const snap  = await R_GSCORES().limit(500).get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  // ── BIBLE MAINTIX ──
  const R_BIBLE_ART = () => db.collection('bible_articles');
  const R_BIBLE_CMT = () => db.collection('bible_comments');

  function listenBibleArticles(cb) {
    return R_BIBLE_ART().orderBy('updatedAt', 'desc').limit(500).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }
  async function addBibleArticle(data) {
    const ref = await R_BIBLE_ART().add(data);
    return ref.id;
  }
  async function updateBibleArticle(id, data) {
    await R_BIBLE_ART().doc(id).update(data);
  }
  async function deleteBibleArticle(id) {
    const batch = db.batch();
    const cmts = await R_BIBLE_CMT().where('articleId', '==', id).get();
    cmts.docs.forEach(d => batch.delete(d.ref));
    batch.delete(R_BIBLE_ART().doc(id));
    await batch.commit();
  }
  async function incrementBibleViews(id) {
    await R_BIBLE_ART().doc(id).update({ viewCount: FV.increment(1) });
  }
  async function toggleBibleLike(id, userName, currentlyLiked) {
    await R_BIBLE_ART().doc(id).update({
      likes: currentlyLiked ? FV.arrayRemove(userName) : FV.arrayUnion(userName)
    });
  }
  function listenBibleComments(articleId, cb) {
    return R_BIBLE_CMT().where('articleId', '==', articleId).orderBy('createdAt', 'asc').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('bible_comments'));
  }
  async function addBibleComment(data) {
    await R_BIBLE_CMT().add({ ...data, createdAt: FV.serverTimestamp() });
  }
  async function deleteBibleComment(id) {
    await R_BIBLE_CMT().doc(id).delete();
  }

  // ── BIBLE CATEGORIES ──
  const R_BIBLE_CAT = () => db.collection('bibleCategories');

  function listenBibleCategories(cb) {
    return R_BIBLE_CAT().orderBy('order').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }
  async function addBibleCategory(data) {
    const { id: specId, ...rest } = data;
    const payload = { ...rest, createdAt: FV.serverTimestamp() };
    if (specId) {
      const ref = R_BIBLE_CAT().doc(specId);
      const snap = await ref.get();
      if (!snap.exists) await ref.set(payload);
      return specId;
    }
    const newRef = await R_BIBLE_CAT().add(payload);
    return newRef.id;
  }
  async function updateBibleCategory(id, data) {
    await R_BIBLE_CAT().doc(id).update(data);
  }
  async function deleteBibleCategory(id) {
    await R_BIBLE_CAT().doc(id).delete();
  }
  async function countBibleCategoryArticles(catId) {
    const snap = await R_BIBLE_ART().where('category', '==', catId).get();
    return snap.size;
  }
  async function moveBibleCategoryArticles(fromId, toId) {
    const snap = await R_BIBLE_ART().where('category', '==', fromId).get();
    if (!snap.size) return 0;
    const batch = db.batch();
    snap.docs.forEach(d => batch.update(d.ref, { category: toId }));
    await batch.commit();
    return snap.size;
  }

  // ── PLANNING MODULE ──
  const R_PLAN_ENT = () => db.collection('planning_entries');
  const R_PLAN_SHF = () => db.collection('planning_shifts');

  const _DEF_SHIFTS = [
    { code:'1',   name:'Matin',     color:'#FDE047', textColor:'#1a1a1a', start:'08:00', end:'16:33', bold:false, order:0 },
    { code:'2',   name:'Journée',   color:'#9CA3AF', textColor:'#1a1a1a', start:'09:00', end:'17:33', bold:false, order:1 },
    { code:'3',   name:'Ap-Midi',   color:'#3B82F6', textColor:'#ffffff', start:'10:00', end:'18:33', bold:false, order:2 },
    { code:'4',   name:'Soir',      color:'#EF4444', textColor:'#ffffff', start:'13:00', end:'21:33', bold:false, order:3 },
    { code:'RH',  name:'Repos',     color:'#22C55E', textColor:'#1a1a1a', start:'',      end:'',      bold:true,  order:4 },
    { code:'CP',  name:'Congé',     color:'#F97316', textColor:'#1a1a1a', start:'',      end:'',      bold:true,  order:5 },
    { code:'JFL', name:'J.Férié',   color:'#F97316', textColor:'#1a1a1a', start:'',      end:'',      bold:true,  order:6 },
    { code:'EXT', name:'Extérieur', color:'#FFFFFF', textColor:'#1a1a1a', start:'',      end:'',      bold:true,  order:7 },
  ];

  function listenPlanningShifts(cb) {
    _unsub.planning_shifts = R_PLAN_SHF().orderBy('order').onSnapshot(snap => {
      cb(snap.empty ? _DEF_SHIFTS : snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.planning_shifts;
  }

  async function loadPlanningMonth(year, month) {
    const ym = `${year}-${String(month + 1).padStart(2,'0')}`;
    const snap = await R_PLAN_ENT().where('ym', '==', ym).get();
    const map = {};
    snap.docs.forEach(d => {
      const data = d.data();
      map[`${data.userId}_${data.date}`] = data;
    });
    return map;
  }

  function listenPlanningEntries(yms, cb) {
    // yms: array of "YYYY-MM" strings to listen to (1 or 2 for cross-month week view)
    const unsubs = yms.map(ym =>
      R_PLAN_ENT().where('ym', '==', ym).onSnapshot(snap => {
        const map = {};
        snap.docs.forEach(d => {
          const data = d.data();
          map[`${data.userId}_${data.date}`] = data;
        });
        cb(ym, map);
      })
    );
    return () => unsubs.forEach(u => u());
  }

  async function setPlanningEntry(userId, dateStr, shiftCode) {
    const user = (window.MX.state.users || []).find(u => u.id === userId);
    const ym = dateStr.slice(0, 7);
    const actor = window.MX.state.adminUser
      ? (window.MX.state.adminUser.email || 'admin')
      : (window.MX.state.currentUser ? window.MX.state.currentUser.name : 'system');
    await R_PLAN_ENT().doc(`${userId}_${dateStr}`).set({
      userId,
      userName: user ? user.name : userId,
      date: dateStr,
      ym,
      shiftCode,
      updatedBy: actor,
      updatedAt: FV.serverTimestamp()
    });
    if (window.MX.state.planningEntries) {
      window.MX.state.planningEntries[`${userId}_${dateStr}`] = { userId, userName: user ? user.name : userId, date: dateStr, ym, shiftCode };
    }
  }

  async function deletePlanningEntry(userId, dateStr) {
    await R_PLAN_ENT().doc(`${userId}_${dateStr}`).delete();
    if (window.MX.state.planningEntries) {
      delete window.MX.state.planningEntries[`${userId}_${dateStr}`];
    }
  }

  async function savePlanningShifts(shiftsArray) {
    const snap = await R_PLAN_SHF().get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    shiftsArray.forEach(s => batch.set(R_PLAN_SHF().doc(), s));
    await batch.commit();
  }

  // ── GESTION SEMAINE TECH — MODÈLES DE CRÉNEAUX ──────────────────────────
  // Un "modèle de créneau" EST son horaire (nom, heures, couleur, icône) ET
  // sa liste de tâches — contrairement à planning_shifts ci-dessus (codes
  // courts régénérés en bloc à chaque sauvegarde, voir savePlanningShifts),
  // chaque modèle a un ID Firestore STABLE et individuel (jamais dérivé du
  // nom ni des horaires) : renommer/recolorer un modèle plus tard ne casse
  // jamais une semaine déjà préparée qui le référence (voir week_slots plus
  // bas, qui copie — ne référence jamais en direct — le contenu du modèle).
  const R_SHIFT_TPL = () => db.collection('shift_templates');

  function listenShiftTemplates(cb) {
    _unsub.shift_templates = R_SHIFT_TPL().orderBy('order').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('shift_templates'));
    return _unsub.shift_templates;
  }
  async function addShiftTemplate(data) {
    const snap = await R_SHIFT_TPL().orderBy('order', 'desc').limit(1).get();
    const nextOrder = snap.empty ? 0 : ((snap.docs[0].data().order || 0) + 1);
    const ref = await R_SHIFT_TPL().add(Object.assign({ order: nextOrder }, data, { createdAt: FV.serverTimestamp() }));
    return ref.id;
  }
  async function updateShiftTemplate(id, data) {
    await R_SHIFT_TPL().doc(id).update(Object.assign({}, data, { updatedAt: FV.serverTimestamp() }));
  }
  async function deleteShiftTemplate(id) {
    await R_SHIFT_TPL().doc(id).delete();
  }
  async function duplicateShiftTemplate(id) {
    const snap = await R_SHIFT_TPL().doc(id).get();
    if (!snap.exists) throw new Error('Modèle introuvable');
    const src = snap.data();
    return addShiftTemplate(Object.assign({}, src, {
      name: (src.name || 'Modèle') + ' (copie)',
      tasks: (src.tasks || []).map(t => Object.assign({}, t)),
    }));
  }

  // ── GESTION SEMAINE TECH — AFFECTATIONS RÉELLEMENT DATÉES ───────────────
  // Un seul document par semaine réelle (weekKey format "AAAA_Wnn", voir
  // MX.checkWeekOf/MX.weekKeyOf — même algorithme que checklist.js pour que
  // les clés s'alignent partout), contenant pour chaque jour la liste
  // ORDONNÉE des instances de créneau de CETTE semaine précise. Une instance
  // est une COPIE figée du modèle au moment du chargement (nom, horaire,
  // couleur, icône, tâches) — modifier le modèle source plus tard ne doit
  // JAMAIS rejaillir sur une semaine déjà préparée. L'avancement (tâche
  // faite/non faite) est stocké directement sur chaque tâche de l'instance
  // (chaque instance a EXACTEMENT un technicien assigné, donc pas besoin
  // d'un système de "propriétaire de coche" séparé comme pour l'ancien
  // config/checks — la case cochée appartient sans ambiguïté à l'instance).
  const R_WEEK_SLOTS = () => db.collection('week_slots');

  // Retourne directement la fonction de désabonnement (comme listenRoles,
  // listenMaintenance, etc.) plutôt que de passer par le registre partagé
  // _unsub : plusieurs appelants indépendants (le listener global de
  // app.js pour la semaine en cours, et la navigation propre à l'écran
  // Gestion semaine tech, potentiellement sur une AUTRE semaine) doivent
  // pouvoir coexister sans se couper l'un l'autre.
  //
  // Sécurisation phase C (C3) : les coches vivent dans week_slot_checks/
  // {weekKey} (voir firestore.rules) et sont SUPERPOSÉES ici à la lecture —
  // tous les écrans (checklist, Mes missions, Accueil, Gestion semaine tech,
  // RVI…) reçoivent donc la valeur effective sans modification. Chaque tâche
  // du technicien courant dont la synchronisation n'est pas confirmée porte
  // en plus t.sync = { state: 'pending'|'refused'|'conflict', reason }.
  function listenWeekSlots(weekKey, cb) {
    let wk, ck, timer = null;
    const emit = () => {
      if (wk === undefined) return;
      if (ck === undefined) {
        // Coches pas encore reçues : court délai pour éviter d'afficher un
        // état « non coché » transitoire, puis affichage sans superposition.
        if (!timer) timer = setTimeout(() => { timer = null; if (ck === undefined) { ck = null; emit(); } }, 1500);
        return;
      }
      cb(wk ? _wsApplyChecks(wk, ck || {}, weekKey, true) : null);
    };
    const u1 = R_WEEK_SLOTS().doc(weekKey).onSnapshot(snap => {
      wk = snap.exists ? snap.data() : null;
      _wsRaw[weekKey] = wk;
      emit();
    }, _fsError('week_slots'));
    const u2 = R_WSC().doc(weekKey).onSnapshot(snap => {
      ck = snap.exists ? (snap.data() || {}) : {};
      _wsChecksCache[weekKey] = ck;
      const md = snap.metadata;
      if (!md || (!md.fromCache && !md.hasPendingWrites)) _wsReconcile(weekKey, ck);
      emit();
    }, err => { if (ck === undefined) ck = null; emit(); _fsError('week_slot_checks')(err); });
    const l = { weekKey, emit };
    _wsListeners.push(l);
    return () => {
      u1(); u2(); if (timer) clearTimeout(timer);
      const i = _wsListeners.indexOf(l); if (i >= 0) _wsListeners.splice(i, 1);
    };
  }
  async function getWeekSlots(weekKey) {
    const [snap, cs] = await Promise.all([
      R_WEEK_SLOTS().doc(weekKey).get(),
      R_WSC().doc(weekKey).get().catch(() => null),
    ]);
    if (!snap.exists) return null;
    return _wsApplyChecks(snap.data(), cs && cs.exists ? cs.data() : {}, weekKey, false);
  }

  // ── COCHES DES CRÉNEAUX — week_slot_checks/{weekKey} (phase C3) ─────────
  const R_WSC = () => db.collection('week_slot_checks');
  const _wsRaw = {};           // dernier week_slots/{wk} brut reçu
  const _wsChecksCache = {};   // dernier week_slot_checks/{wk} reçu
  const _wsListeners = [];
  const _wsInflight = {};      // clé wk|tâche → écriture en cours sur ce client
  const _wsLocalRev = {};
  const WS_PENDING_KEY = 'mx_wsc_pending_v1';
  function _wsLoadPending() {
    try { const v = JSON.parse(localStorage.getItem(WS_PENDING_KEY) || '{}'); return (v && typeof v === 'object') ? v : {}; }
    catch (e) { return {}; }
  }
  let _wsPending = _wsLoadPending();
  function _wsSavePending() {
    // Purge des entrées anciennes (> 14 jours) : jamais de croissance infinie.
    const lim = Date.now() - 14 * 86400000;
    Object.keys(_wsPending).forEach(k => { if (!_wsPending[k] || (_wsPending[k].ts || 0) < lim) delete _wsPending[k]; });
    try { localStorage.setItem(WS_PENDING_KEY, JSON.stringify(_wsPending)); } catch (e) {}
  }
  function _wsMe() {
    const cu = window.MX && MX.state && MX.state.currentUser;
    if (cu && cu.id) return { id: cu.id, name: cu.name || '' };
    const ad = window.MX && MX.state && MX.state.adminUser;
    const uid = (typeof auth !== 'undefined' && auth.currentUser) ? auth.currentUser.uid : '';
    return { id: uid, name: ad ? (ad.email || 'Administrateur') : '' };
  }
  function _wsEmit(weekKey) { _wsListeners.forEach(l => { if (l.weekKey === weekKey) { try { l.emit(); } catch (e) {} } }); }
  function _wsSyncStateOf(weekKey, taskId) {
    const p = _wsPending[weekKey + '|' + taskId];
    if (!p) return null;
    const me = _wsMe();
    if (!me.id || p.userId !== me.id) return null;
    return { state: p.state, reason: p.reason || '', done: p.done };
  }
  // Valeur effective = entrée week_slot_checks si présente, sinon done
  // historique de week_slots. Sans entrée : objet d'origine conservé.
  function _wsApplyChecks(weekData, checks, weekKey, withSync) {
    if (!weekData) return weekData;
    const ck = checks || {};
    const hasCk = Object.keys(ck).some(k => k !== '_k');
    const hasSync = withSync && Object.keys(_wsPending).some(k => k.indexOf(weekKey + '|') === 0);
    if (!hasCk && !hasSync) return weekData;
    const days = weekData.days || {};
    const outDays = {};
    Object.keys(days).forEach(dayId => {
      const list = days[dayId];
      outDays[dayId] = !Array.isArray(list) ? list : list.map(inst => {
        if (!inst || !Array.isArray(inst.tasks)) return inst;
        return Object.assign({}, inst, { tasks: inst.tasks.map(t => {
          if (!t || !t.id) return t;
          let nt = t;
          const e = ck[t.id];
          if (e && typeof e === 'object' && typeof e.done === 'boolean' && e.done !== !!t.done) nt = Object.assign({}, nt, { done: e.done });
          if (hasSync) { const s = _wsSyncStateOf(weekKey, t.id); if (s) nt = Object.assign({}, nt, { sync: s }); }
          return nt;
        }) });
      });
    });
    return Object.assign({}, weekData, { days: outDays });
  }
  function _wsErr(code, message) { const e = new Error(message); e.code = code; e.mxMessage = message; return e; }
  function _wsOwns(inst, me) {
    if (!inst || !me.id) return false;
    if (inst.userId) return inst.userId === me.id;
    return !!(inst.userName && inst.userName === me.name);
  }
  function _wsCanManage() {
    return !!(window.MX && MX.Auth && (MX.Auth.isAdmin() || (MX.Auth.canSeeAll && MX.Auth.canSeeAll())));
  }
  async function _wsWrite(weekKey, dayId, instanceId, taskId, done, me, fromServer) {
    const opt = fromServer ? { source: 'server' } : undefined;
    let wkData = fromServer ? undefined : _wsRaw[weekKey];
    if (wkData === undefined) { const s = await R_WEEK_SLOTS().doc(weekKey).get(opt); wkData = s.exists ? s.data() : null; }
    const list = (wkData && wkData.days && wkData.days[dayId]) || [];
    const i = list.findIndex(x => x && x.id === instanceId);
    if (i < 0) throw _wsErr('ws-not-found', 'Créneau introuvable (retiré ou modifié par un responsable).');
    const j = (list[i].tasks || []).findIndex(t => t && t.id === taskId);
    if (j < 0) throw _wsErr('ws-not-found', 'Tâche introuvable (déplacée ou retirée par un responsable).');
    let ck = fromServer ? undefined : _wsChecksCache[weekKey];
    if (ck === undefined) { const s = await R_WSC().doc(weekKey).get(opt); ck = s.exists ? (s.data() || {}) : {}; }
    const key = weekKey + '|' + taskId;
    const srvRev = (ck[taskId] && typeof ck[taskId].rev === 'number') ? ck[taskId].rev : 0;
    const prevRev = fromServer ? srvRev : Math.max(srvRev, _wsLocalRev[key] || 0);
    const rev = prevRev + 1;
    _wsLocalRev[key] = rev;
    if (_wsPending[key]) { _wsPending[key].rev = rev; _wsSavePending(); }
    const entry = { done: !!done, by: me.id, byName: (me.name || '').slice(0, 120), at: FV.serverTimestamp(), dayId, instanceId, i, j, rev };
    try {
      await R_WSC().doc(weekKey).set({ _k: taskId, [taskId]: entry }, { merge: true });
    } catch (e) {
      if (_wsLocalRev[key] === rev) _wsLocalRev[key] = prevRev;
      throw e;
    }
  }
  // Refus du serveur : diagnostic sur l'état SERVEUR (jamais le cache) —
  // créneau réaffecté/retiré → Refusé ; modifiée entre-temps par quelqu'un
  // d'autre → Conflit à résoudre (rien n'est écrasé) ; simple position
  // décalée (réorganisation) → nouvel essai unique avec les positions à jour.
  async function _wsOnRejected(weekKey, dayId, instanceId, taskId, done, me, baseRev, err) {
    let wkData = null, ck = {};
    try {
      const [a, b] = await Promise.all([R_WEEK_SLOTS().doc(weekKey).get({ source: 'server' }), R_WSC().doc(weekKey).get({ source: 'server' })]);
      wkData = a.exists ? a.data() : null; ck = b.exists ? (b.data() || {}) : {};
    } catch (e) {
      return { state: 'refused', reason: 'Enregistrement refusé par le serveur.' };
    }
    const list = (wkData && wkData.days && wkData.days[dayId]) || [];
    const inst = list.find(x => x && x.id === instanceId);
    const task = inst && (inst.tasks || []).find(t => t && t.id === taskId);
    if (!inst || !task) return { state: 'refused', reason: 'Créneau ou tâche retiré(e) par un responsable.' };
    if (!_wsCanManage() && !_wsOwns(inst, me)) return { state: 'refused', reason: 'Ce créneau est désormais affecté à ' + (inst.userName || 'un autre technicien') + '.' };
    const e = ck[taskId];
    const srvRev = (e && typeof e.rev === 'number') ? e.rev : 0;
    if (e && e.by !== me.id && srvRev >= baseRev) {
      if (e.done === !!done) return { state: 'synced' };
      return { state: 'conflict', reason: 'Modifiée entre-temps par ' + (e.byName || 'un responsable') + ' (' + (e.done ? 'cochée' : 'décochée') + ').' };
    }
    try {
      await _wsWrite(weekKey, dayId, instanceId, taskId, done, me, true);
      return { state: 'synced' };
    } catch (e2) {
      return { state: 'refused', reason: (e2 && e2.mxMessage) || 'Refusé par le serveur (session expirée ou droits insuffisants).' };
    }
  }
  async function _wsCommit(weekKey, dayId, instanceId, taskId, done) {
    const me = _wsMe();
    const key = weekKey + '|' + taskId;
    _wsPending[key] = { weekKey, dayId, instanceId, taskId, done: !!done, userId: me.id, state: 'pending', ts: Date.now(), rev: 0 };
    _wsSavePending();
    _wsInflight[key] = (_wsInflight[key] || 0) + 1;
    _wsEmit(weekKey);
    let res;
    try {
      await _wsWrite(weekKey, dayId, instanceId, taskId, done, me, false);
      res = { state: 'synced' };
    } catch (err) {
      if (err && err.code === 'ws-not-found') res = { state: 'refused', reason: err.mxMessage };
      else {
        const p = _wsPending[key];
        res = await _wsOnRejected(weekKey, dayId, instanceId, taskId, done, me, p && p.rev ? p.rev : 1, err);
      }
    } finally {
      _wsInflight[key] = Math.max(0, (_wsInflight[key] || 1) - 1);
    }
    const cur = _wsPending[key];
    // Une coche plus récente sur la même tâche remplace celle-ci : seul le
    // dernier geste détermine l'état affiché.
    if (cur && cur.done === !!done && cur.userId === me.id) {
      if (res.state === 'synced') delete _wsPending[key];
      else Object.assign(cur, { state: res.state, reason: res.reason || '' });
      _wsSavePending();
    }
    _wsEmit(weekKey);
    if (res.state !== 'synced') throw _wsErr(res.state === 'conflict' ? 'ws-conflict' : 'ws-refused', res.reason || 'Enregistrement refusé.');
    return res;
  }
  // Après un rechargement : une coche restée « en attente » (file locale
  // perdue avec la page) est confirmée si le serveur l'a reçue, rejouée si
  // personne n'a modifié la tâche depuis, sinon signalée en conflit.
  function _wsReconcile(weekKey, ck) {
    const me = _wsMe();
    let changed = false;
    Object.keys(_wsPending).forEach(key => {
      const p = _wsPending[key];
      if (!p || p.weekKey !== weekKey || p.state !== 'pending' || p.userId !== me.id || _wsInflight[key]) return;
      const e = ck[p.taskId];
      const srvRev = (e && typeof e.rev === 'number') ? e.rev : 0;
      if (e && e.by === me.id && e.done === p.done && (!p.rev || srvRev >= p.rev)) { delete _wsPending[key]; changed = true; return; }
      if (e && e.by !== me.id && p.rev && srvRev >= p.rev) {
        Object.assign(p, { state: 'conflict', reason: 'Modifiée entre-temps par ' + (e.byName || 'un responsable') + '.' }); changed = true; return;
      }
      _wsCommit(weekKey, p.dayId, p.instanceId, p.taskId, p.done).catch(() => {});
    });
    if (changed) { _wsSavePending(); setTimeout(() => _wsEmit(weekKey), 0); }
  }
  function wsSyncBadge(sync) {
    if (!sync || !sync.state) return '';
    const esc = (window.MX && MX.esc) ? MX.esc : (s => String(s));
    const M = {
      pending:  ['fa-clock', 'En attente de synchronisation', '#a16207', 'rgba(234,179,8,.14)'],
      refused:  ['fa-ban', 'Refusé', '#dc2626', 'rgba(239,68,68,.12)'],
      conflict: ['fa-triangle-exclamation', 'Conflit à résoudre', '#c2410c', 'rgba(249,115,22,.14)'],
    }[sync.state];
    if (!M) return '';
    return '<span class="mx-sync mx-sync--' + sync.state + '" title="' + esc(M[1] + (sync.reason ? ' — ' + sync.reason : '')) + '" style="display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:8px;margin-left:6px;white-space:nowrap;color:' + M[2] + ';background:' + M[3] + '"><i class="fas ' + M[0] + '"></i> ' + M[1] + '</span>';
  }
  async function ensureWeekSlots(weekKey, weekLabel, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    if (snap.exists) return snap.data();
    const doc = { weekKey, weekLabel: weekLabel || weekKey, days: {}, createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), updatedBy: actor || '' };
    await R_WEEK_SLOTS().doc(weekKey).set(doc);
    return doc;
  }
  async function loadTemplateIntoWeekDay(weekKey, weekLabel, dayId, templateId, userId, userName, actor) {
    const tplSnap = await R_SHIFT_TPL().doc(templateId).get();
    if (!tplSnap.exists) throw new Error('Modèle introuvable');
    const tpl = tplSnap.data();
    const wkSnap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days   = (wkSnap.exists && wkSnap.data().days) || {};
    const list   = days[dayId] || [];
    const instance = {
      id: uuid(),
      templateId,
      name:  tpl.name  || 'Créneau',
      icon:  tpl.icon  || '',
      color: tpl.color || '#6B7280',
      start: tpl.start || '',
      end:   tpl.end   || '',
      userId:   userId   || null,
      userName: userName || '',
      order: list.length,
      tasks: (tpl.tasks || []).map(t => ({ id: uuid(), text: t.text, order: t.order || 0, done: false })),
    };
    await R_WEEK_SLOTS().doc(weekKey).set({
      weekKey, weekLabel: weekLabel || weekKey,
      days: { [dayId]: list.concat([instance]) },
      updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
    return instance.id;
  }
  async function setWeekSlotAssignee(weekKey, dayId, instanceId, userId, userName, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days = (snap.exists && snap.data().days) || {};
    const list = (days[dayId] || []).map(inst =>
      inst.id === instanceId ? Object.assign({}, inst, { userId: userId || null, userName: userName || '' }) : inst
    );
    await R_WEEK_SLOTS().doc(weekKey).set({
      days: { [dayId]: list }, updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
  }
  // Sécurisation phase C (C3) : la coche n'est plus écrite dans week_slots
  // (réservé aux responsables) mais dans week_slot_checks/{weekKey} — une
  // entrée vérifiable par les règles (tâche réelle, titulaire, révision).
  // Hors ligne : l'écriture est mise en file par le SDK et l'état « En attente
  // de synchronisation » est affiché jusqu'à la confirmation du serveur ;
  // refus / conflit : rejet de la promesse (code ws-refused / ws-conflict,
  // message dans e.mxMessage) et état affiché sur la tâche. `actor` est
  // conservé pour la compatibilité des appelants (l'auteur vient de la session).
  async function setWeekSlotTaskDone(weekKey, dayId, instanceId, taskId, done, actor) {
    return _wsCommit(weekKey, dayId, instanceId, taskId, !!done);
  }
  async function deleteWeekSlotInstance(weekKey, dayId, instanceId, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days = (snap.exists && snap.data().days) || {};
    const list = (days[dayId] || []).filter(inst => inst.id !== instanceId);
    await R_WEEK_SLOTS().doc(weekKey).set({
      days: { [dayId]: list }, updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
  }
  // Copie INTÉGRALE (structure + techniciens) d'une semaine vers une autre —
  // nouvelles instances (nouveaux id), jamais de référence partagée avec la
  // semaine source : modifier la copie ne touche jamais l'originale, et vice
  // versa. Les tâches repartent toutes à "non faites" (done:false).
  // Les déplacements manuels (movedFrom, voir moveWeekSlotTask ci-dessous)
  // sont une personnalisation TEMPORAIRE de la semaine source — une copie
  // vers une autre semaine doit repartir de la configuration normale du
  // modèle, jamais reproduire le déplacement. Pour chaque tâche marquée
  // movedFrom, la copie la replace donc dans SA COPIE de l'instance
  // d'origine (jamais dans l'instance d'origine de la semaine SOURCE, qui
  // n'est ni lue ni modifiée), sans le marqueur movedFrom. Si l'instance
  // d'origine a elle-même été retirée de la semaine source entre-temps
  // (deleteWeekSlotInstance), aucune reconstruction n'est tentée : la
  // tâche reste, dans la copie, là où elle se trouvait au moment de la
  // copie — seule façon de ne jamais perdre une tâche. `warnings` liste
  // ces cas pour que l'appelant (ou un test) puisse les signaler.
  async function copyWeekSlots(fromWeekKey, toWeekKey, toWeekLabel, actor) {
    const snap = await R_WEEK_SLOTS().doc(fromWeekKey).get();
    if (!snap.exists) throw new Error('Semaine source introuvable');
    const src = snap.data();
    const newDays = {};
    const warnings = [];
    Object.keys(src.days || {}).forEach(dayId => {
      const srcList = src.days[dayId] || [];
      const idMap = {};
      srcList.forEach(inst => { idMap[inst.id] = uuid(); });

      const perInstanceTasks = {};
      srcList.forEach(inst => { perInstanceTasks[idMap[inst.id]] = []; });

      srcList.forEach(inst => {
        (inst.tasks || []).forEach(t => {
          const copiedTask = Object.assign({}, t, { done: false });
          delete copiedTask.movedFrom;
          if (t.movedFrom) {
            const originNewId = idMap[t.movedFrom];
            if (originNewId) {
              perInstanceTasks[originNewId].push(copiedTask);
            } else {
              // Instance d'origine introuvable dans la source — pas de
              // perte : la tâche reste dans son instance actuelle, sans
              // le marqueur temporaire (elle redevient une tâche normale
              // de cette instance dans la copie).
              perInstanceTasks[idMap[inst.id]].push(copiedTask);
              warnings.push({ dayId, taskId: t.id, taskText: t.text, missingOriginInstanceId: t.movedFrom, keptInInstanceId: idMap[inst.id] });
            }
          } else {
            perInstanceTasks[idMap[inst.id]].push(copiedTask);
          }
        });
      });

      newDays[dayId] = srcList.map(inst => Object.assign({}, inst, {
        id: idMap[inst.id],
        tasks: perInstanceTasks[idMap[inst.id]].map((t, i) => Object.assign({}, t, { order: i })),
      }));
    });
    await R_WEEK_SLOTS().doc(toWeekKey).set({
      weekKey: toWeekKey, weekLabel: toWeekLabel || toWeekKey, days: newDays,
      createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    });
    return { warnings };
  }

  // ── RÉPARTITION TEMPORAIRE DES MISSIONS (Gestion semaine tech) ───────────
  // Déplace une tâche d'une instance de créneau vers une autre, TOUJOURS au
  // sein du même jour (aucune validation de "même jour" ici : c'est à
  // l'appelant de ne jamais passer un dayId différent — voir gestion-semaine
  // -tech.js, qui ne construit jamais d'appel inter-jours). N'écrit QUE
  // week_slots/{weekKey} — jamais shift_templates : la tâche déplacée est
  // une copie déjà figée dans l'instance, le modèle source n'est jamais lu
  // ni modifié par cette fonction.
  //
  // movedFrom mémorise l'instance D'ORIGINE (celle où la tâche a été copiée
  // depuis le modèle la toute première fois) : un second déplacement ne
  // l'écrase PAS, pour que "Restaurer l'emplacement d'origine" retrouve
  // toujours le bon créneau même après plusieurs déplacements successifs.
  // Écriture ATOMIQUE unique (un seul .set) : retrait de la source et ajout
  // en destination sont dans le même document, donc dans la même requête —
  // jamais d'état intermédiaire "tâche nulle part"/"tâche aux deux endroits"
  // visible côté Firestore.
  async function moveWeekSlotTask(weekKey, dayId, fromInstanceId, toInstanceId, taskId, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days = (snap.exists && snap.data().days) || {};
    const list = days[dayId] || [];
    const fromInst = list.find(i => i.id === fromInstanceId);
    const toInst   = list.find(i => i.id === toInstanceId);
    if (!fromInst || !toInst) throw new Error('Créneau introuvable');
    const task = (fromInst.tasks || []).find(t => t.id === taskId);
    if (!task) throw new Error('Tâche introuvable');
    const movedTask = Object.assign({}, task, {
      order: (toInst.tasks || []).length,
      movedFrom: task.movedFrom || fromInstanceId,
    });
    const newList = list.map(inst => {
      if (inst.id === fromInstanceId) return Object.assign({}, inst, { tasks: (inst.tasks || []).filter(t => t.id !== taskId) });
      if (inst.id === toInstanceId)   return Object.assign({}, inst, { tasks: (inst.tasks || []).concat([movedTask]) });
      return inst;
    });
    await R_WEEK_SLOTS().doc(weekKey).set({
      days: { [dayId]: newList }, updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
  }

  // Remet une tâche déplacée dans son instance d'origine (movedFrom) et
  // efface le marqueur — une fois restaurée, la tâche redevient une tâche
  // normale de son créneau d'origine, indiscernable d'une tâche jamais
  // déplacée. Ne fait rien (throw) si la tâche n'a jamais été déplacée ou
  // si son instance d'origine n'existe plus (ex. créneau retiré entre
  // temps) — jamais de perte de tâche silencieuse dans ce cas.
  async function restoreWeekSlotTask(weekKey, dayId, taskId, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days = (snap.exists && snap.data().days) || {};
    const list = days[dayId] || [];
    let fromInst = null, task = null;
    list.forEach(inst => { const t = (inst.tasks || []).find(x => x.id === taskId); if (t) { fromInst = inst; task = t; } });
    if (!fromInst || !task || !task.movedFrom) throw new Error('Rien à restaurer pour cette tâche');
    const toInst = list.find(i => i.id === task.movedFrom);
    if (!toInst) throw new Error('Créneau d\'origine introuvable (a peut-être été retiré)');
    const restoredTask = Object.assign({}, task, { order: (toInst.tasks || []).length });
    delete restoredTask.movedFrom;
    const newList = list.map(inst => {
      if (inst.id === fromInst.id)  return Object.assign({}, inst, { tasks: (inst.tasks || []).filter(t => t.id !== taskId) });
      if (inst.id === task.movedFrom) return Object.assign({}, inst, { tasks: (inst.tasks || []).concat([restoredTask]) });
      return inst;
    });
    await R_WEEK_SLOTS().doc(weekKey).set({
      days: { [dayId]: newList }, updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
  }

  // Annule TOUS les déplacements manuels d'une journée en restaurant chaque
  // tâche marquée movedFrom vers son instance d'origine — jamais une
  // reconstruction depuis shift_templates (qui écraserait les coches, les
  // affectations et toute tâche ajoutée manuellement). Une tâche dont
  // l'instance d'origine n'existe plus reste où elle est (pas de perte).
  async function resetWeekSlotDayMoves(weekKey, dayId, actor) {
    const snap = await R_WEEK_SLOTS().doc(weekKey).get();
    const days = (snap.exists && snap.data().days) || {};
    const list = days[dayId] || [];
    const byId = {};
    list.forEach(inst => { byId[inst.id] = (inst.tasks || []).slice(); });
    list.forEach(inst => {
      (inst.tasks || []).forEach(t => {
        if (t.movedFrom && byId[t.movedFrom]) {
          byId[inst.id] = byId[inst.id].filter(x => x.id !== t.id);
          const restored = Object.assign({}, t, { order: byId[t.movedFrom].length });
          delete restored.movedFrom;
          byId[t.movedFrom] = byId[t.movedFrom].concat([restored]);
        }
      });
    });
    const newList = list.map(inst => Object.assign({}, inst, { tasks: byId[inst.id] }));
    await R_WEEK_SLOTS().doc(weekKey).set({
      days: { [dayId]: newList }, updatedAt: FV.serverTimestamp(), updatedBy: actor || ''
    }, { merge: true });
  }

  // ── GESTION SEMAINE TECH — MODÈLES DE SEMAINE (week_templates) ───────────
  // Un modèle de semaine décrit, pour CHAQUE jour (lundi → dimanche) et pour
  // CHAQUE créneau, s'il est actif et quelles missions il contient. Chaque
  // cellule jour × créneau possède SA PROPRE liste de missions (identifiants
  // distincts) : aucune donnée n'est partagée entre deux jours, modifier le
  // mardi soir ne peut donc jamais toucher le lundi soir.
  //
  // COPIE FIGÉE DES CRÉNEAUX (columns) : le modèle de semaine stocke sa propre
  // copie du nom, de l'icône, de la couleur et des horaires de chaque modèle
  // de créneau (shift_templates) au moment où la colonne est capturée. Une
  // modification ultérieure d'un modèle de créneau ne change JAMAIS
  // silencieusement un modèle de semaine : diffWeekTemplateColumns() permet
  // de détecter l'écart, refreshWeekTemplateColumn() de le reprendre
  // EXPLICITEMENT, colonne par colonne. L'application à une semaine utilise
  // EXCLUSIVEMENT cette copie figée — jamais shift_templates en direct.
  //
  // INDÉPENDANCE DES SEMAINES GÉNÉRÉES : applyWeekTemplateToWeek() COPIE les
  // missions dans week_slots (nouveaux identifiants de tâches) ; une semaine
  // générée ne référence jamais le modèle autrement que par des marqueurs
  // informatifs (weekTemplateId/weekTemplateName) — modifier ou archiver le
  // modèle ensuite ne la modifie jamais.
  //
  // VERSION (anti-écrasement) : chaque modèle porte un compteur `version`.
  // Toute écriture (enregistrement, activation, archivage) se fait en
  // transaction et exige la version lue à l'ouverture : si un autre
  // responsable a enregistré entre-temps, l'écriture est REFUSÉE (code
  // 'version-conflict') au lieu d'écraser son travail.
  //
  // ARCHIVAGE : aucune suppression définitive n'est proposée (pas de
  // deleteWeekTemplate) ; un modèle archivé reste lisible, n'est plus
  // modifiable ni applicable, et peut être réactivé ou dupliqué.
  //
  // Collection distincte de shift_templates (décision validée) : aucun code
  // existant de shift_templates / week_slots n'est modifié ici. NOTE : la
  // collection week_templates n'a PAS encore de règle dans firestore.rules —
  // sans elle, Firestore refuse toute lecture/écriture en production (règle
  // à ajouter et déployer AVANT l'interface, sur validation séparée).
  // Toutes ces vérifications sont CÔTÉ CLIENT : sans règle serveur adaptée,
  // elles protègent contre les erreurs, pas contre un client malveillant.
  const R_WEEK_TPL = () => db.collection('week_templates');
  const WT_LIMITS = {
    name: 80, description: 300, missionText: 200, category: 40,
    columnName: 60, icon: 16,
    columns: 12, missionsPerCell: 60, missionsTotal: 600,
  };
  const WT_COLUMN_FIELDS = ['name', 'icon', 'color', 'start', 'end'];
  const WT_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
  const WT_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const WT_WEEKKEY_RE = /^\d{4}_W(0[1-9]|[1-4]\d|5[0-3])$/;
  const WT_DEFAULT_COLOR = '#6B7280';
  // Semaine type V2 : postes fixes définis DANS la semaine type (rôle), et jours
  // du week-end (servis uniquement par la liste commune Soir week/JFL).
  const WT_ROLES = ['matin', 'journee', 'soir', 'jfl'];
  const WT_WEEKEND = ['samedi', 'dimanche'];
  // HORAIRES PERSONNALISÉS (V2) : postes en nombre variable (rôle 'custom'),
  // définis UNE fois (nom, horaires, couleur) et activés jour par jour (y
  // compris le week-end). Aucun modèle de créneau : la source est la clé de
  // l'horaire, préfixée — identifiant STABLE recopié dans les postes des
  // semaines (templateId), qui ne sont jamais confondus avec Matin/Journée/Soir.
  const WT_CUSTOM = 'custom';
  const WT_CUSTOM_PREFIX = 'custom:';
  function _wtIsCustom(c) { return !!(c && c.role === WT_CUSTOM); }
  function _wtCustomInst(i) { return !!(i && (i.role === WT_CUSTOM || String(i.templateId || '').indexOf(WT_CUSTOM_PREFIX) === 0)); }

  function _wtDayIds() { return DAYS.map(d => d.id); }
  function _wtClone(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function _wtErr(code, message, extra) { const e = new Error(message); e.code = code; if (extra) Object.assign(e, extra); return e; }
  function _wtStr(v) { return typeof v === 'string' ? v : (v === undefined || v === null ? '' : String(v)); }
  function _wtLocalDateStr(d) {
    const x = d || new Date();
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
  }
  function _wtLocalTimeStr(d) {
    const x = d || new Date();
    return String(x.getHours()).padStart(2, '0') + ':' + String(x.getMinutes()).padStart(2, '0');
  }
  function isValidWeekKey(weekKey) { return typeof weekKey === 'string' && WT_WEEKKEY_RE.test(weekKey); }
  // Valeurs de créneau "sûres" pour une CAPTURE depuis shift_templates (dont
  // l'historique peut contenir des valeurs inattendues) : couleur invalide ->
  // gris par défaut, horaire invalide -> vide. La VALIDATION stricte
  // (normalizeWeekTemplate) refuse, elle, toute valeur invalide.
  function _wtSafeColor(c) { const s = _wtStr(c); return WT_COLOR_RE.test(s) ? s : WT_DEFAULT_COLOR; }
  function _wtSafeTime(t) { const s = _wtStr(t); return WT_TIME_RE.test(s) ? s : ''; }

  // Capture FIGÉE des modèles de créneau actifs (ordre conservé). Pure.
  function buildWeekTemplateColumns(shiftTemplates) {
    const capturedAt = new Date().toISOString();
    return (shiftTemplates || [])
      .filter(t => t && t.id && t.active !== false)
      .slice().sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(t => ({
        key: uuid(), sourceShiftTemplateId: t.id,
        name: (_wtStr(t.name).trim() || 'Créneau').slice(0, WT_LIMITS.columnName),
        icon: _wtStr(t.icon).slice(0, WT_LIMITS.icon),
        color: _wtSafeColor(t.color), start: _wtSafeTime(t.start), end: _wtSafeTime(t.end), capturedAt,
      }));
  }
  // Grille vide : chaque jour × colonne inactif, sans mission. Pure.
  function emptyWeekTemplateDays(columns) {
    const days = {};
    _wtDayIds().forEach(dayId => {
      days[dayId] = {};
      (columns || []).forEach(c => { days[dayId][c.key] = { active: false, missions: [] }; });
    });
    return days;
  }

  // Validation + nettoyage d'un modèle (pure, ne lit/n'écrit rien). Lève une
  // erreur code 'invalid-week-template' si une donnée est invalide. Garantit
  // l'indépendance des cellules : un identifiant de mission présent dans
  // deux cellules (copier-coller de code, import…) est régénéré dans la
  // seconde — deux cellules ne peuvent jamais partager une mission.
  function normalizeWeekTemplate(data) {
    const bad = msg => _wtErr('invalid-week-template', msg);
    const src = (data && typeof data === 'object') ? data : {};
    const name = _wtStr(src.name).trim();
    if (!name) throw bad('Le nom du modèle est obligatoire.');
    if (name.length > WT_LIMITS.name) throw bad('Nom trop long (' + WT_LIMITS.name + ' caractères maximum).');
    const description = _wtStr(src.description).trim();
    if (description.length > WT_LIMITS.description) throw bad('Description trop longue (' + WT_LIMITS.description + ' caractères maximum).');

    if (!Array.isArray(src.columns) || !src.columns.length) throw bad('Le modèle doit contenir au moins un créneau.');
    if (src.columns.length > WT_LIMITS.columns) throw bad('Trop de créneaux (' + WT_LIMITS.columns + ' maximum).');
    // SEMAINE TYPE V2 : reconnue à la présence d'un rôle sur ses postes. Le
    // format V1 (sans rôle) est traité EXACTEMENT comme avant.
    const isV2 = src.columns.some(c => c && typeof c === 'object' && c.role !== undefined && c.role !== '');
    const seenRoles = {};
    const seenMissionIds = {};
    let total = 0;
    // Validation commune d'une liste de missions (cellule jour × poste, ou liste
    // commune Soir week/JFL en V2). Identifiants uniques dans tout le modèle.
    const normMissions = (list, where) => {
      if (list !== undefined && !Array.isArray(list)) throw bad('Liste de missions invalide (' + where + ').');
      const l = list || [];
      if (l.length > WT_LIMITS.missionsPerCell) throw bad('Trop de missions pour un créneau (' + WT_LIMITS.missionsPerCell + ' maximum, ' + where + ').');
      total += l.length;
      if (total > WT_LIMITS.missionsTotal) throw bad('Trop de missions dans le modèle (' + WT_LIMITS.missionsTotal + ' maximum).');
      return l.map((m, i) => {
        const text = _wtStr(m && m.text).trim();
        if (!text) throw bad('Une mission sans texte a été trouvée (' + where + ').');
        if (text.length > WT_LIMITS.missionText) throw bad('Mission trop longue (' + WT_LIMITS.missionText + ' caractères maximum).');
        let id = _wtStr(m && m.id);
        if (!id || seenMissionIds[id]) id = uuid();
        seenMissionIds[id] = true;
        const out = { id, text, order: i };
        const category = _wtStr(m && m.category).trim();
        if (category) {
          if (category.length > WT_LIMITS.category) throw bad('Catégorie trop longue (' + WT_LIMITS.category + ' caractères maximum).');
          out.category = category;
        }
        return out;
      });
    };
    const seenKeys = {}, seenSources = {};
    const columns = src.columns.map(c => {
      if (!c || typeof c !== 'object') throw bad('Créneau invalide.');
      const key = _wtStr(c.key);
      if (!key) throw bad('Créneau sans identifiant.');
      if (seenKeys[key]) throw bad('Créneau en double : ' + key);
      seenKeys[key] = true;
      const source = _wtStr(c.sourceShiftTemplateId);
      if (!source) throw bad('Chaque créneau doit référencer son modèle de créneau d\'origine (sourceShiftTemplateId).');
      if (seenSources[source]) throw bad('Le même modèle de créneau ne peut apparaître qu\'une fois.');
      seenSources[source] = true;
      const colName = _wtStr(c.name).trim() || 'Créneau';
      if (colName.length > WT_LIMITS.columnName) throw bad('Nom de créneau trop long (' + WT_LIMITS.columnName + ' caractères maximum).');
      const icon = _wtStr(c.icon);
      if (icon.length > WT_LIMITS.icon) throw bad('Icône de créneau invalide.');
      const color = _wtStr(c.color) || WT_DEFAULT_COLOR;
      if (!WT_COLOR_RE.test(color)) throw bad('Couleur de créneau invalide (format attendu #RRGGBB) : ' + color);
      const start = _wtStr(c.start), end = _wtStr(c.end);
      if (start && !WT_TIME_RE.test(start)) throw bad('Heure de début invalide (format attendu HH:MM) : ' + start);
      if (end && !WT_TIME_RE.test(end)) throw bad('Heure de fin invalide (format attendu HH:MM) : ' + end);
      const out = { key, sourceShiftTemplateId: source, name: colName, icon, color, start, end, capturedAt: _wtStr(c.capturedAt) };
      if (isV2 && _wtStr(c.role) === WT_CUSTOM) {
        // Horaire personnalisé : source = sa propre clé (aucun modèle de créneau).
        if (source !== WT_CUSTOM_PREFIX + key) throw bad('Horaire personnalisé « ' + colName + ' » : identifiant de source invalide.');
        out.role = WT_CUSTOM;
        out.archived = c.archived === true;      // archivé : conservé, jamais appliqué
        out.holidays = c.holidays === true;      // servi aussi les jours fériés (sinon non)
        return out;
      }
      if (isV2) {
        const role = _wtStr(c.role);
        if (WT_ROLES.indexOf(role) === -1) throw bad('Rôle de poste invalide : ' + (role || '(vide)') + ' (attendu : matin, journee, soir, jfl ou horaire personnalisé).');
        if (seenRoles[role]) throw bad('Le poste « ' + role + ' » ne peut apparaître qu\'une fois.');
        seenRoles[role] = true;
        out.role = role;
        // Soir week/JFL : UNE SEULE liste de missions, commune au samedi, au
        // dimanche et à tous les jours fériés (jamais une liste par jour).
        if (role === 'jfl') out.missions = normMissions(c.missions, 'Soir week/JFL');
      }
      return out;
    });

    const srcDays = (src.days && typeof src.days === 'object') ? src.days : {};
    const days = {};
    _wtDayIds().forEach(dayId => {
      const srcDay = (srcDays[dayId] && typeof srcDays[dayId] === 'object') ? srcDays[dayId] : {};
      const weekend = WT_WEEKEND.indexOf(dayId) !== -1;
      days[dayId] = {};
      columns.forEach(c => {
        const cell = (srcDay[c.key] && typeof srcDay[c.key] === 'object') ? srcDay[c.key] : {};
        if (!isV2) {
          days[dayId][c.key] = { active: cell.active === true, missions: normMissions(cell.missions, dayId) };
          return;
        }
        if (c.role === WT_CUSTOM) {
          // Horaire personnalisé : tous les jours possibles, week-end compris ;
          // l'activation par jour est conservée même archivé (réactivation).
          days[dayId][c.key] = { active: cell.active === true, missions: normMissions(cell.missions, dayId + ' · ' + c.name) };
          return;
        }
        if (c.role === 'jfl') {
          // Liste commune : aucune mission propre à un jour. En semaine, le poste
          // JFL ne s'active que les jours fériés (décidé à l'application).
          if (Array.isArray(cell.missions) && cell.missions.length) throw bad('Soir week/JFL : les missions appartiennent à la liste commune, pas au ' + dayId + '.');
          days[dayId][c.key] = { active: weekend ? cell.active !== false : false, missions: [] };
          return;
        }
        // Postes standards : le week-end utilise uniquement Soir week/JFL.
        if (weekend) {
          if (cell.active === true || (Array.isArray(cell.missions) && cell.missions.length)) throw bad('Le ' + dayId + ' utilise uniquement Soir week/JFL (poste « ' + c.name + ' » non autorisé).');
          days[dayId][c.key] = { active: false, missions: [] };
          return;
        }
        days[dayId][c.key] = { active: cell.active === true, missions: normMissions(cell.missions, dayId) };
      });
    });

    return { name, description, active: src.active !== false, columns, days };
  }

  // Écart entre la copie figée et les modèles de créneau ACTUELS. Pure.
  // status : 'ok' | 'changed' | 'source-missing' | 'source-inactive'
  function diffWeekTemplateColumns(tpl, shiftTemplates) {
    const byId = {};
    (shiftTemplates || []).forEach(t => { if (t && t.id) byId[t.id] = t; });
    return ((tpl && tpl.columns) || []).map(c => {
      if (_wtIsCustom(c)) return { key: c.key, status: 'ok', changes: {} };   // horaire personnalisé : aucun modèle de créneau
      const cur = byId[c.sourceShiftTemplateId];
      if (!cur) return { key: c.key, status: 'source-missing', changes: {} };
      const changes = {};
      WT_COLUMN_FIELDS.forEach(f => {
        const frozen = _wtStr(c[f]), now = _wtStr(cur[f]);
        if (frozen !== now) changes[f] = { frozen, current: now };
      });
      if (cur.active === false) return { key: c.key, status: 'source-inactive', changes };
      return { key: c.key, status: Object.keys(changes).length ? 'changed' : 'ok', changes };
    });
  }
  // Reprise EXPLICITE des valeurs actuelles d'un modèle de créneau dans UNE
  // colonne. Retourne un NOUVEAU modèle (pure) ; missions et activations
  // inchangées. Valeurs invalides côté shift_templates neutralisées.
  function refreshWeekTemplateColumn(tpl, columnKey, shiftTemplate) {
    const out = _wtClone(tpl);
    const col = (out.columns || []).find(c => c.key === columnKey);
    if (!col) throw _wtErr('invalid-week-template', 'Créneau introuvable.');
    if (!shiftTemplate || shiftTemplate.id !== col.sourceShiftTemplateId) throw _wtErr('invalid-week-template', 'Le modèle de créneau ne correspond pas à cette colonne.');
    const fresh = buildWeekTemplateColumns([Object.assign({}, shiftTemplate, { active: true })])[0];
    WT_COLUMN_FIELDS.forEach(f => { col[f] = fresh[f]; });
    col.capturedAt = fresh.capturedAt;
    return out;
  }
  // Ajout EXPLICITE d'une colonne (copie figée) ; jamais automatique. Pure.
  function addWeekTemplateColumn(tpl, shiftTemplate) {
    const out = _wtClone(tpl);
    out.columns = out.columns || [];
    if (!shiftTemplate || !shiftTemplate.id) throw _wtErr('invalid-week-template', 'Modèle de créneau invalide.');
    if (out.columns.some(c => c.sourceShiftTemplateId === shiftTemplate.id)) throw _wtErr('invalid-week-template', 'Ce modèle de créneau est déjà une colonne du modèle.');
    if (out.columns.length >= WT_LIMITS.columns) throw _wtErr('invalid-week-template', 'Trop de créneaux (' + WT_LIMITS.columns + ' maximum).');
    const col = buildWeekTemplateColumns([Object.assign({}, shiftTemplate, { active: true })])[0];
    out.columns.push(col);
    out.days = out.days || {};
    _wtDayIds().forEach(dayId => {
      out.days[dayId] = out.days[dayId] || {};
      out.days[dayId][col.key] = { active: false, missions: [] };
    });
    return out;
  }

  // ── SEMAINE TYPE V2 : postes fixes, missions par jour, liste JFL commune ──
  // Un modèle V2 porte un rôle sur chacun de ses postes (matin, journee, soir,
  // jfl). Chaque jour × poste standard a SA liste de missions ; le poste
  // Soir week/JFL a UNE liste commune (samedi, dimanche, jours fériés). Aucun
  // modèle de créneau n'est créé : sourceShiftTemplateId ne sert qu'aux
  // valeurs par défaut (nom, icône, couleur, horaires), copiées et modifiables.
  function isWeekTemplateV2(tpl) {
    return !!(tpl && Array.isArray(tpl.columns) && tpl.columns.some(c => c && c.role));
  }
  // Construction d'un modèle V2 vierge (pure). refs : { matin, journee, soir,
  // jfl } = modèles de créneau de référence ; overrides : { role: {name,
  // icon, color, start, end} } (valeurs propres à la semaine type).
  function buildWeekTemplateV2(refs, overrides, base) {
    const capturedAt = new Date().toISOString();
    const columns = WT_ROLES.filter(r => refs && refs[r] && refs[r].id).map(r => {
      const s = refs[r], o = (overrides && overrides[r]) || {};
      const col = {
        key: uuid(), role: r, sourceShiftTemplateId: s.id,
        name: (_wtStr(o.name || s.name).trim() || 'Poste').slice(0, WT_LIMITS.columnName),
        icon: _wtStr(o.icon !== undefined ? o.icon : s.icon).slice(0, WT_LIMITS.icon),
        color: _wtSafeColor(o.color || s.color), start: _wtSafeTime(o.start || s.start), end: _wtSafeTime(o.end || s.end), capturedAt,
      };
      if (r === 'jfl') col.missions = [];
      return col;
    });
    if (!columns.length) throw _wtErr('invalid-week-template', 'Aucun poste de référence fourni.');
    const days = {};
    _wtDayIds().forEach(d => {
      days[d] = {};
      const weekend = WT_WEEKEND.indexOf(d) !== -1;
      columns.forEach(c => { days[d][c.key] = { active: c.role === 'jfl' ? weekend : !weekend, missions: [] }; });
    });
    const b = base || {};
    return normalizeWeekTemplate({ name: b.name || 'Semaine type', description: b.description || '', active: b.active !== false, columns, days });
  }
  // Nouvelle semaine type V2 VIERGE reprenant les postes (nom, icône, couleur,
  // horaires, modèle de référence) d'une semaine type V2 existante — sans
  // missions. Aucun modèle de créneau n'est lu, créé ni modifié. Pure.
  function blankWeekTemplateV2From(tpl, base) {
    if (!isWeekTemplateV2(tpl)) throw _wtErr('not-v2', 'Modèle de départ non V2.');
    const refs = {}, over = {};
    tpl.columns.filter(c => !_wtIsCustom(c)).forEach(c => { refs[c.role] = { id: c.sourceShiftTemplateId }; over[c.role] = { name: c.name, icon: c.icon, color: c.color, start: c.start, end: c.end }; });
    const out = buildWeekTemplateV2(refs, over, base);
    // Horaires personnalisés NON archivés : repris (nouvelle clé, mêmes jours),
    // sans missions.
    tpl.columns.filter(c => _wtIsCustom(c) && !c.archived).forEach(c => {
      const key = uuid();
      out.columns.push({ key, role: WT_CUSTOM, sourceShiftTemplateId: WT_CUSTOM_PREFIX + key, name: c.name, icon: c.icon || '', color: c.color, start: c.start || '', end: c.end || '', capturedAt: '', archived: false, holidays: c.holidays === true });
      _wtDayIds().forEach(d => { out.days[d][key] = { active: !!(tpl.days && tpl.days[d] && tpl.days[d][c.key] && tpl.days[d][c.key].active), missions: [] }; });
    });
    return normalizeWeekTemplate(out);
  }
  // Chevauchements d'horaires (pur, INFORMATIF : jamais bloquant). Signale, jour
  // par jour, deux postes actifs dont les plages se recouvrent, dès qu'un
  // horaire personnalisé est concerné (les recouvrements volontaires entre
  // Matin / Journée / Soir ne sont pas signalés). Plage passant minuit : fin + 24 h.
  function weekTemplateOverlaps(tpl) {
    const out = [];
    if (!isWeekTemplateV2(tpl)) return out;
    const mins = s => { const m = WT_TIME_RE.exec(_wtStr(s)); return m ? parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(3, 5), 10) : null; };
    const range = c => { const a = mins(c.start), b = mins(c.end); if (a === null || b === null) return null; return [a, b <= a ? b + 1440 : b]; };
    _wtDayIds().forEach(dayId => {
      const weekend = WT_WEEKEND.indexOf(dayId) !== -1;
      const cols = (tpl.columns || []).filter(c => {
        if (c.archived) return false;
        const cell = tpl.days && tpl.days[dayId] && tpl.days[dayId][c.key];
        if (_wtIsCustom(c)) return !!(cell && cell.active);
        if (c.role === 'jfl') return weekend && !!(cell && cell.active);
        return !weekend && !!(cell && cell.active);
      });
      for (let i = 0; i < cols.length; i++) for (let j = i + 1; j < cols.length; j++) {
        const a = cols[i], b = cols[j];
        if (!_wtIsCustom(a) && !_wtIsCustom(b)) continue;
        const ra = range(a), rb = range(b);
        if (!ra || !rb) continue;
        if (ra[0] < rb[1] && rb[0] < ra[1]) out.push({ dayId, a: { key: a.key, name: a.name, start: a.start, end: a.end }, b: { key: b.key, name: b.name, start: b.start, end: b.end } });
      }
    });
    return out;
  }
  function _wtNormText(s) { return _wtStr(s).replace(/\s+/g, ' ').trim().toLowerCase(); }
  // Missions servies pour un jour × poste : liste commune pour Soir week/JFL.
  function _wtMissionsFor(tpl, dayId, col) {
    if (col.role === 'jfl') return col.missions || [];
    const cell = tpl.days && tpl.days[dayId] && tpl.days[dayId][col.key];
    return (cell && cell.missions) || [];
  }
  // Liste visée par une opération (cellule jour × poste, ou liste commune JFL).
  function _wtTargetList(t, dayId, colKey) {
    const col = (t.columns || []).find(c => c.key === colKey);
    if (!col) throw _wtErr('invalid-op', 'Poste introuvable dans la semaine type.');
    if (col.role === 'jfl') { col.missions = col.missions || []; return { list: col.missions, shared: true, col }; }
    if (col.archived) throw _wtErr('column-archived', 'L\'horaire « ' + col.name + ' » est archivé : réactivez-le avant d\'y ajouter des missions.');
    if (WT_WEEKEND.indexOf(dayId) !== -1 && !_wtIsCustom(col)) throw _wtErr('invalid-op', 'Le ' + dayId + ' utilise uniquement Soir week/JFL.');
    const cell = t.days && t.days[dayId] && t.days[dayId][colKey];
    if (!cell) throw _wtErr('invalid-op', 'Jour ou poste introuvable dans la semaine type.');
    cell.missions = cell.missions || [];
    return { list: cell.missions, shared: false, cell, col };
  }
  function _wtFindMission(t, missionId) {
    for (const c of (t.columns || [])) {
      if (c.role !== 'jfl') continue;
      const i = (c.missions || []).findIndex(m => m.id === missionId);
      if (i !== -1) return { list: c.missions, index: i, shared: true, colKey: c.key, dayId: null };
    }
    for (const d of _wtDayIds()) for (const c of (t.columns || [])) {
      const cell = t.days && t.days[d] && t.days[d][c.key];
      const i = cell ? (cell.missions || []).findIndex(m => m.id === missionId) : -1;
      if (i !== -1) return { list: cell.missions, index: i, shared: false, colKey: c.key, dayId: d };
    }
    return null;
  }
  // Opération sur UNE mission d'un modèle V2 (pure : renvoie un nouveau modèle
  // validé). op.type :
  //   add    { dayId, colKey, text, missionId? } — missionId fourni par l'appelant
  //          rend l'ajout IDEMPOTENT (une relance après coupure réseau n'ajoute
  //          pas deux fois la même mission)
  //   edit   { missionId, text }
  //   remove { missionId }
  //   move   { missionId, toDayId, toColKey, toIndex? } — réordonner (même
  //          liste), changer de poste ou de jour ; Soir week/JFL = liste commune
  // Seule la liste concernée change ; aucun autre jour ni poste n'est touché.
  function applyWeekTemplateMissionOp(tpl, op) {
    if (!isWeekTemplateV2(tpl)) throw _wtErr('not-v2', 'Cette action est réservée aux semaines types V2.');
    const t = _wtClone(tpl);
    const o = op || {};
    const txt = s => {
      const x = _wtStr(s).trim();
      if (!x) throw _wtErr('invalid-op', 'Le texte de la mission est obligatoire.');
      if (x.length > WT_LIMITS.missionText) throw _wtErr('invalid-op', 'Mission trop longue (' + WT_LIMITS.missionText + ' caractères maximum).');
      return x;
    };
    if (o.type === 'add') {
      const text = txt(o.text);
      if (o.missionId && _wtFindMission(t, o.missionId)) return normalizeWeekTemplate(t); // déjà enregistrée
      const tg = _wtTargetList(t, o.dayId, o.colKey);
      tg.list.push({ id: o.missionId || uuid(), text, order: tg.list.length });
      if (tg.cell) tg.cell.active = true; // ajouter une mission active le poste ce jour-là
    } else if (o.type === 'edit') {
      const f = _wtFindMission(t, o.missionId);
      if (!f) throw _wtErr('mission-not-found', 'Cette mission n\'existe plus (supprimée entre-temps ?).');
      f.list[f.index].text = txt(o.text);
    } else if (o.type === 'remove') {
      // R3 — IDEMPOTENT : une suppression rejouée (« Réessayer » après une réponse
      // perdue, ou mission déjà supprimée par un autre responsable) ne fait rien :
      // le résultat voulu (mission absente) est déjà atteint.
      const f = _wtFindMission(t, o.missionId);
      if (!f) return normalizeWeekTemplate(t);
      f.list.splice(f.index, 1);
    } else if (o.type === 'move') {
      const f = _wtFindMission(t, o.missionId);
      if (!f) throw _wtErr('mission-not-found', 'Cette mission n\'existe plus (supprimée entre-temps ?).');
      const tg = _wtTargetList(t, o.toDayId, o.toColKey);
      // R3 — déplacement « en fin de liste » rejoué alors que la mission est déjà
      // dans la liste de destination : rien à faire (jamais déplacée deux fois).
      if (f.list === tg.list && typeof o.toIndex !== 'number') return normalizeWeekTemplate(t);
      const m = f.list.splice(f.index, 1)[0];
      const idx = typeof o.toIndex === 'number' ? Math.max(0, Math.min(o.toIndex, tg.list.length)) : tg.list.length;
      tg.list.splice(idx, 0, m);
      if (tg.cell) tg.cell.active = true;
    } else if (o.type === 'toggle') {
      // Activer / désactiver un poste standard un jour de semaine.
      // Horaire personnalisé : tous les jours, week-end compris ; « retirer d'un
      // jour » = désactiver (définition et missions conservées).
      const col = (t.columns || []).find(c => c.key === o.colKey);
      if (!col || col.role === 'jfl') throw _wtErr('invalid-op', 'Ce poste ne s\'active pas jour par jour.');
      if (WT_WEEKEND.indexOf(o.dayId) !== -1 && !_wtIsCustom(col)) throw _wtErr('invalid-op', 'Le ' + o.dayId + ' utilise uniquement Soir week/JFL.');
      if (col.archived && o.active) throw _wtErr('column-archived', 'L\'horaire « ' + col.name + ' » est archivé : réactivez-le d\'abord.');
      const cell = t.days && t.days[o.dayId] && t.days[o.dayId][o.colKey];
      if (!cell) throw _wtErr('invalid-op', 'Jour ou poste introuvable dans la semaine type.');
      cell.active = !!o.active;
    } else if (o.type === 'meta') {
      // Nom / description de la semaine type (validés par normalizeWeekTemplate).
      if (o.name !== undefined) t.name = _wtStr(o.name);
      if (o.description !== undefined) t.description = _wtStr(o.description);
    } else if (o.type === 'column') {
      // Réglages d'un poste PROPRES à la semaine type (aucun modèle de créneau modifié).
      const col = (t.columns || []).find(c => c.key === o.colKey);
      if (!col) throw _wtErr('invalid-op', 'Poste introuvable dans la semaine type.');
      if (_wtIsCustom(col) && o.name !== undefined && !_wtStr(o.name).trim()) throw _wtErr('invalid-op', 'Le nom de l\'horaire est obligatoire.');
      ['name', 'icon', 'color', 'start', 'end'].forEach(f => { if (o[f] !== undefined) col[f] = _wtStr(o[f]); });
      if (o.holidays !== undefined) {
        if (!_wtIsCustom(col)) throw _wtErr('invalid-op', 'Seuls les horaires personnalisés se règlent pour les jours fériés.');
        col.holidays = !!o.holidays;
      }
    } else if (o.type === 'addColumn') {
      // Nouvel horaire personnalisé. colKey fourni par l'appelant : ajout
      // IDEMPOTENT (une relance après coupure réseau ne crée pas de doublon).
      if (o.colKey && (t.columns || []).some(c => c.key === o.colKey)) return normalizeWeekTemplate(t);
      const name = _wtStr(o.name).trim();
      if (!name) throw _wtErr('invalid-op', 'Le nom de l\'horaire est obligatoire.');
      if (!_wtStr(o.start) || !_wtStr(o.end)) throw _wtErr('invalid-op', 'Les heures de début et de fin sont obligatoires.');
      if ((t.columns || []).length >= WT_LIMITS.columns) throw _wtErr('column-limit', 'Nombre maximal d\'horaires atteint (' + WT_LIMITS.columns + ' postes par semaine type, archivés compris). Supprimez un horaire inutilisé.');
      const key = _wtStr(o.colKey) || uuid();
      const days = Array.isArray(o.days) ? o.days : [];
      t.columns.push({ key, role: WT_CUSTOM, sourceShiftTemplateId: WT_CUSTOM_PREFIX + key, name, icon: _wtStr(o.icon), color: _wtStr(o.color) || WT_DEFAULT_COLOR, start: _wtStr(o.start), end: _wtStr(o.end), capturedAt: '', archived: false, holidays: !!o.holidays });
      t.days = t.days || {};
      _wtDayIds().forEach(d => { t.days[d] = t.days[d] || {}; t.days[d][key] = { active: days.indexOf(d) !== -1, missions: [] }; });
    } else if (o.type === 'archiveColumn') {
      // Archiver (ou réactiver) un horaire personnalisé : définition, jours et
      // missions CONSERVÉS ; un horaire archivé n'est plus jamais appliqué.
      const col = (t.columns || []).find(c => c.key === o.colKey);
      if (!col) throw _wtErr('invalid-op', 'Horaire introuvable dans la semaine type.');
      if (!_wtIsCustom(col)) throw _wtErr('invalid-op', 'Les postes Matin, Journée, Soir et Soir week/JFL ne s\'archivent pas.');
      col.archived = o.archived !== false;
    } else if (o.type === 'deleteColumn') {
      // Suppression DÉFINITIVE d'un horaire personnalisé jamais utilisé (contrôle
      // d'utilisation fait AVANT, voir updateWeekTemplateMission). Idempotente.
      const idx = (t.columns || []).findIndex(c => c.key === o.colKey);
      if (idx === -1) return normalizeWeekTemplate(t);
      if (!_wtIsCustom(t.columns[idx])) throw _wtErr('invalid-op', 'Les postes Matin, Journée, Soir et Soir week/JFL ne se suppriment pas.');
      t.columns.splice(idx, 1);
      _wtDayIds().forEach(d => { if (t.days && t.days[d]) delete t.days[d][o.colKey]; });
    } else {
      throw _wtErr('invalid-op', 'Opération inconnue : ' + o.type);
    }
    return normalizeWeekTemplate(t);
  }
  // ÉCRITURES CONCURRENTES (audit) : avec le SDK web, quand un autre responsable
  // a écrit le même document entre la lecture et la validation, les RÈGLES
  // refusent l'écriture (version ≠ courante + 1) — le SDK ne rejoue PAS la
  // transaction et remonte « permission-denied ». On relit alors les versions
  // lues : si l'une a changé, c'est un CONFLIT (pas un problème de droits).
  const _WT_RACE_CODES = ['permission-denied', 'aborted', 'failed-precondition'];
  async function _wtVersionsChanged(seen) {
    try {
      for (const id of Object.keys(seen)) {
        const sn = await R_WEEK_TPL().doc(id).get();
        const v = sn.exists ? (typeof sn.data().version === 'number' ? sn.data().version : 0) : -1;
        if (v !== seen[id]) return true;
      }
    } catch (e) { return false; }                      // relecture impossible : vrai refus
    return false;
  }
  async function _wtIsRace(e, seen) { return !!(e && _WT_RACE_CODES.indexOf(e.code) !== -1 && Object.keys(seen).length && await _wtVersionsChanged(seen)); }
  function _wtConflictErr() {
    return _wtErr('version-conflict', 'Un autre responsable a modifié les semaines types au même moment. Rien n\'a été enregistré : rechargez puis réessayez.');
  }
  // ENREGISTREMENT IMMÉDIAT d'une opération sur une mission (transaction) : le
  // modèle est RELU dans la transaction et l'opération appliquée sur la version
  // la plus récente — deux responsables qui modifient deux postes différents ne
  // perdent rien (Firestore rejoue la transaction en cas d'écriture concurrente).
  // Une transaction exige le serveur : hors connexion, elle ÉCHOUE (rien n'est
  // mis en attente) — l'appelant doit afficher l'échec, jamais un faux succès.
  // Renvoie { version, template } (modèle validé tel qu'enregistré).
  // Conflit d'écriture concurrente : l'opération (ajout idempotent par missionId,
  // modification, suppression, déplacement…) est REJOUÉE sur la dernière version
  // (jusqu'à 4 essais) — aucune modification perdue, aucun faux refus de droits.
  // File d'attente PAR MODÈLE sur ce client : les actions d'un même responsable
  // (ex. plusieurs tâches ajoutées d'affilée) s'enregistrent l'une après l'autre,
  // jamais en concurrence entre elles. Conflit avec un AUTRE responsable : rejeu
  // avec un délai aléatoire croissant (jusqu'à 8 essais).
  const _wtOpQueue = {};
  // Utilisation d'un horaire personnalisé dans les semaines réelles (lecture
  // seule) : postes dont la source est cet horaire, toutes semaines confondues.
  async function weekTemplateColumnUsage(colKey) {
    const src = WT_CUSTOM_PREFIX + _wtStr(colKey);
    const snap = await R_WEEK_SLOTS().get();
    const weeks = [];
    let posts = 0;
    snap.docs.forEach(d => {
      const days = (d.data() || {}).days || {};
      let n = 0;
      Object.keys(days).forEach(k => (Array.isArray(days[k]) ? days[k] : []).forEach(i => { if (i && i.templateId === src) n++; }));
      if (n) { weeks.push(d.id); posts += n; }
    });
    weeks.sort();
    return { weeks, posts };
  }
  function updateWeekTemplateMission(id, op, actor) {
    const prev = _wtOpQueue[id] || Promise.resolve();
    const run = prev.catch(() => {}).then(() => _wtMissionWithRetry(id, op, actor));
    _wtOpQueue[id] = run.catch(() => {});
    return run;
  }
  async function _wtMissionWithRetry(id, op, actor) {
    const o = Object.assign({}, op || {});
    if (o.type === 'add' && !o.missionId) o.missionId = uuid();   // rejeu sans doublon
    if (o.type === 'addColumn' && !o.colKey) o.colKey = uuid();   // rejeu sans doublon
    // Un horaire déjà utilisé dans une semaine réelle n'est JAMAIS supprimé :
    // il doit être archivé (les postes des semaines gardent leur copie).
    if (o.type === 'deleteColumn') {
      const usage = await weekTemplateColumnUsage(o.colKey);
      if (usage.weeks.length) throw _wtErr('column-in-use', 'Cet horaire est utilisé dans ' + usage.weeks.length + ' semaine(s) (' + usage.weeks.join(', ') + ') : archivez-le au lieu de le supprimer.', { usage });
    }
    for (let attempt = 1; ; attempt++) {
      const seen = {};
      try { return await _wtMissionTx(id, o, actor, seen); }
      catch (e) {
        if (await _wtIsRace(e, seen)) {
          if (attempt < 8) { await new Promise(r => setTimeout(r, 40 + Math.random() * 120 * attempt)); continue; }
          throw _wtConflictErr();
        }
        throw e;
      }
    }
  }
  async function _wtMissionTx(id, op, actor, seen) {
    const ref = R_WEEK_TPL().doc(id);
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (snap.exists) seen[id] = typeof snap.data().version === 'number' ? snap.data().version : 0;
      if (!snap.exists) throw _wtErr('not-found', 'Modèle de semaine introuvable.');
      const cur = snap.data() || {};
      if (cur.archived === true) throw _wtErr('archived', 'Ce modèle est archivé : réactivez-le avant de le modifier.');
      let clean;
      try { clean = normalizeWeekTemplate(_wtClone(cur)); }
      catch (e) { throw _wtErr('invalid-week-template', 'Modèle invalide : ' + e.message); }
      const next = applyWeekTemplateMissionOp(clean, op);
      const curVersion = typeof cur.version === 'number' ? cur.version : 0;
      // Rien n'a changé (ex. ajout relancé déjà enregistré) : aucune écriture.
      if (JSON.stringify([next.name, next.description, next.columns, next.days]) === JSON.stringify([clean.name, clean.description, clean.columns, clean.days])) return { version: curVersion, template: next, unchanged: true };
      const version = curVersion + 1;
      tx.update(ref, { name: next.name, description: next.description, columns: next.columns, days: next.days, version, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
      return { version, template: next };
    });
  }

  // Lecture : renvoie TOUS les modèles (archivés compris, champ archived) —
  // à l'interface de filtrer. Renvoie la fonction de désabonnement.
  // onError (facultatif) : prévient l'appelant qu'un refus (session changée,
  // droits retirés) a coupé l'écouteur, pour qu'il puisse le rouvrir.
  function listenWeekTemplates(cb, onError) {
    return R_WEEK_TPL().orderBy('order').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => {
      _fsError('week_templates')(err);
      if (typeof onError === 'function') onError(err);
    });
  }
  async function _nextWeekTemplateOrder() {
    const snap = await R_WEEK_TPL().orderBy('order', 'desc').limit(1).get();
    return snap.empty ? 0 : ((snap.docs[0].data().order || 0) + 1);
  }
  async function addWeekTemplate(data, actor) {
    const clean = normalizeWeekTemplate(data);
    const order = await _nextWeekTemplateOrder();
    const ref = await R_WEEK_TPL().add(Object.assign({ order }, clean, {
      archived: false, version: 1,
      createdAt: FV.serverTimestamp(), createdBy: actor || '',
      updatedAt: FV.serverTimestamp(), updatedBy: actor || '',
    }));
    return ref.id;
  }
  // Écriture versionnée commune : lit le modèle DANS une transaction, refuse
  // si la version a changé depuis l'ouverture (expectedVersion), puis écrit
  // `fields` avec version+1. Un modèle créé avant l'ajout du compteur
  // (sans `version`) est traité comme version 0.
  async function _writeWeekTemplateVersioned(id, expectedVersion, actor, buildFields) {
    const seen = {};
    try { return await _wtVersionedTx(id, expectedVersion, actor, buildFields, seen); }
    catch (e) { if (await _wtIsRace(e, seen)) throw _wtConflictErr(); throw e; }
  }
  async function _wtVersionedTx(id, expectedVersion, actor, buildFields, seen) {
    const ref = R_WEEK_TPL().doc(id);
    return db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw _wtErr('not-found', 'Modèle de semaine introuvable.');
      const cur = snap.data();
      const curVersion = typeof cur.version === 'number' ? cur.version : 0;
      seen[id] = curVersion;
      const expected = typeof expectedVersion === 'number' ? expectedVersion : 0;
      if (curVersion !== expected) {
        throw _wtErr('version-conflict',
          'Ce modèle a été modifié entre-temps' + (cur.updatedBy ? ' par ' + cur.updatedBy : '') +
          '. Rechargez le modèle avant d\'enregistrer vos changements.',
          { currentVersion: curVersion, expectedVersion: expected, updatedBy: cur.updatedBy || '' });
      }
      const fields = buildFields(cur);
      tx.update(ref, Object.assign({}, fields, { version: curVersion + 1, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' }));
      return curVersion + 1;
    });
  }
  // Remplace INTÉGRALEMENT name/description/active/columns/days (update()
  // remplace chaque champ de premier niveau) : une mission supprimée l'est
  // réellement, jamais réintroduite par une fusion en profondeur.
  // `data.version` = version lue à l'ouverture du modèle (obligatoire pour
  // détecter un conflit). Un modèle archivé n'est pas modifiable.
  async function updateWeekTemplate(id, data, actor) {
    const clean = normalizeWeekTemplate(data);
    return _writeWeekTemplateVersioned(id, data && data.version, actor, cur => {
      if (cur.archived === true) throw _wtErr('archived', 'Ce modèle est archivé : réactivez-le avant de le modifier.');
      return clean;
    });
  }
  async function setWeekTemplateActive(id, active, expectedVersion, actor) {
    return _writeWeekTemplateVersioned(id, expectedVersion, actor, cur => {
      if (cur.archived === true) throw _wtErr('archived', 'Ce modèle est archivé : réactivez-le avant de le modifier.');
      return { active: !!active };
    });
  }
  // UN SEUL MODÈLE ACTIF : active `id` et DÉSACTIVE (jamais archive ni supprime)
  // tous les autres modèles actifs non archivés, dans UNE transaction ; chaque
  // modèle touché est relu et passe à version+1 (règles inchangées). Un modèle
  // modifié entre la lecture de la liste et la transaction fait échouer
  // l'ensemble (version-conflict) : rien n'est écrit. expectedVersions :
  // { id: version } lues par l'appelant (facultatif).
  // AUDIT : TOUS les modèles non archivés (actifs OU NON au moment de la lecture
  // de la liste) sont relus DANS la transaction — un modèle activé entre-temps
  // par un autre responsable est vu et désactivé (sinon deux modèles pouvaient
  // rester actifs). Avec des versions attendues (écran), un modèle concerné dont
  // la version a changé fait tout refuser (version-conflict, message clair).
  // Sans versions attendues (script), un conflit concurrent est rejoué (3 essais).
  async function activateWeekTemplateExclusive(id, actor, expectedVersions) {
    const exp = expectedVersions || {};
    for (let attempt = 1; ; attempt++) {
      const seen = {};
      try { return await _wtActivateTx(id, actor, exp, seen); }
      catch (e) {
        if (await _wtIsRace(e, seen)) { if (!expectedVersions && attempt < 3) continue; throw _wtConflictErr(); }
        throw e;
      }
    }
  }
  async function _wtActivateTx(id, actor, exp, seen) {
    const list = await R_WEEK_TPL().get();
    const others = list.docs.filter(d => d.id !== id && d.data().archived !== true).map(d => d.id);
    return db.runTransaction(async tx => {
      const ref = R_WEEK_TPL().doc(id);
      const snap = await tx.get(ref);
      if (!snap.exists) throw _wtErr('not-found', 'Modèle de semaine introuvable.');
      const cur = snap.data();
      if (cur.archived === true) throw _wtErr('archived', 'Ce modèle est archivé : réactivez-le avant de l\'activer.');
      seen[id] = typeof cur.version === 'number' ? cur.version : 0;
      const oSnaps = [];
      for (const oid of others) oSnaps.push(await tx.get(R_WEEK_TPL().doc(oid)));
      oSnaps.forEach(s => { if (s.exists) seen[s.id] = typeof s.data().version === 'number' ? s.data().version : 0; });
      const check = (s) => {
        const v = typeof s.data().version === 'number' ? s.data().version : 0;
        if (typeof exp[s.id] === 'number' && exp[s.id] !== v) throw _wtErr('version-conflict', 'Le modèle « ' + (s.data().name || s.id) + ' » a été modifié entre-temps. Rechargez avant d\'activer.');
        return v;
      };
      const v0 = check(snap);
      const deactivated = [];
      oSnaps.forEach(s => {
        if (!s.exists || s.data().archived === true || s.data().active === false) return;
        const v = check(s);
        tx.update(R_WEEK_TPL().doc(s.id), { active: false, version: v + 1, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
        deactivated.push({ id: s.id, name: s.data().name || '' });
      });
      if (cur.active !== true) tx.update(ref, { active: true, version: v0 + 1, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
      return { activated: id, deactivated };
    });
  }
  // Archivage (remplace toute suppression définitive). archived=false pour
  // réactiver. Les semaines déjà générées ne sont jamais touchées.
  // opts.deactivate (interface, un seul modèle actif) : archiver désactive aussi le
  // modèle — sinon il redeviendrait actif à sa réactivation (les règles interdisent
  // de modifier « active » en même temps que la réactivation). Défaut : inchangé.
  async function archiveWeekTemplate(id, archived, expectedVersion, actor, opts) {
    const deact = !!(opts && opts.deactivate);
    return _writeWeekTemplateVersioned(id, expectedVersion, actor, () => (archived
      ? Object.assign({ archived: true, archivedAt: FV.serverTimestamp(), archivedBy: actor || '' }, deact ? { active: false } : {})
      : { archived: false }));
  }
  // Duplication : nouvelles identités de mission partout (aucune mission
  // partagée entre l'original et la copie). Possible depuis un modèle
  // archivé ; la copie est un modèle actif, non archivé, version 1.
  // opts.inactive (interface, un seul modèle actif) : la copie est créée désactivée.
  // Défaut : inchangé (la copie reprend l'état du modèle d'origine).
  async function duplicateWeekTemplate(id, actor, opts) {
    const snap = await R_WEEK_TPL().doc(id).get();
    if (!snap.exists) throw _wtErr('not-found', 'Modèle de semaine introuvable.');
    const src = _wtClone(snap.data());
    Object.keys(src.days || {}).forEach(dayId => {
      Object.keys(src.days[dayId] || {}).forEach(k => {
        ((src.days[dayId][k] && src.days[dayId][k].missions) || []).forEach(m => { if (m) m.id = uuid(); });
      });
    });
    // V2 : la liste commune Soir week/JFL reçoit aussi de nouvelles identités.
    (src.columns || []).forEach(c => { ((c && c.missions) || []).forEach(m => { if (m) m.id = uuid(); }); });
    src.name = ((src.name || 'Modèle') + ' (copie)').slice(0, WT_LIMITS.name);
    if (opts && opts.inactive) src.active = false;
    return addWeekTemplate(src, actor);
  }

  // ── APPLICATION D'UN MODÈLE DE SEMAINE À UNE SEMAINE RÉELLE ─────────────
  // Classement PUR (aucune lecture/écriture) de chaque cellule ACTIVE :
  //   add      — aucun créneau de cette source ce jour-là : nouvelle instance
  //   replace  — uniquement si opts.replaceNotStarted ET jour FUTUR : une
  //              instance de cette source existe, aucune tâche cochée, aucune
  //              personnalisation, AUCUNE ACTIVITÉ EXTERNE (note, photo,
  //              transfert) : remplacée EN GARDANT son id, son ordre et son
  //              technicien
  //   skip     — raisons : 'past-week' | 'past-day' | 'slot-ended' |
  //              'today-no-schedule' | 'already-present' | 'today-no-replace' |
  //              'started' | 'completed' | 'customized' | 'has-activity' |
  //              'activity-unknown' | 'today-excluded' (opts.skipToday, Lot 2)
  // Aujourd'hui : uniquement des AJOUTS, et seulement pour un créneau dont
  // l'heure de fin n'est pas passée (horaire inconnu -> refus prudent) ;
  // jamais de remplacement le jour même.
  // opts.activity (requis pour tout remplacement) : { noteKeys: [clé], photoKeys:
  // [clé], transferTaskIds: [id], coveredTaskIds: [id] } — clés
  // "jour_instance_tâche", voir collectWeekActivity(). Sans ces données, une
  // instance candidate au remplacement est ignorée ('activity-unknown').
  // ── TRANSITION SEMAINES TYPES ──
  // Rôle d'un créneau déduit de son nom : un créneau « Matin (Lundi) » ou issu
  // d'un modèle de créneau supprimé est reconnu comme le Matin du jour.
  // Ordre important : « Soir week/JFL » est un JFL, pas un Soir.
  function _wtRole(name) {
    const n = _wtStr(name).toLowerCase();
    if (/jfl|week-?end/.test(n)) return 'jfl';
    if (/matin/.test(n)) return 'matin';
    if (/journ/.test(n)) return 'journee';
    if (/soir/.test(n)) return 'soir';
    return '';
  }
  // Jours fériés NATIONAUX français, calculés pour chaque année (Pâques : algorithme
  // de Meeus/Jones/Butcher). Région Alsace-Moselle (Vendredi saint, 26/12) prévue
  // par la refonte, NON activée.
  const _wtHolCache = {};
  function _wtFrHolidays(year) {
    if (_wtHolCache[year]) return _wtHolCache[year];
    const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    const easter = new Date(year, month - 1, day, 12);
    const plus = n => { const x = new Date(easter); x.setDate(x.getDate() + n); return _wtLocalDateStr(x); };
    const p = s => year + '-' + s;
    const map = {};
    map[p('01-01')] = 'Jour de l\'An'; map[plus(1)] = 'Lundi de Pâques'; map[p('05-01')] = 'Fête du Travail';
    map[p('05-08')] = 'Victoire 1945'; map[plus(39)] = 'Ascension'; map[plus(50)] = 'Lundi de Pentecôte';
    map[p('07-14')] = 'Fête nationale'; map[p('08-15')] = 'Assomption'; map[p('11-01')] = 'Toussaint';
    map[p('11-11')] = 'Armistice 1918'; map[p('12-25')] = 'Noël';
    _wtHolCache[year] = map;
    return map;
  }
  function frHolidayOf(dateStr) {
    const y = parseInt(_wtStr(dateStr).slice(0, 4), 10);
    return y ? (_wtFrHolidays(y)[dateStr] || '') : '';
  }
  function _wtInstanceState(inst) {
    const tasks = inst.tasks || [];
    const done = tasks.filter(t => t.done).length;
    if (done === 0) return 'not-started';
    return done === tasks.length ? 'completed' : 'started';
  }
  function _wtSlotEnded(col, nowTime) {
    const end = _wtStr(col.end), start = _wtStr(col.start);
    if (!end) return null;                        // horaire inconnu
    if (start && end <= start) return false;      // créneau qui passe minuit : pas terminé le jour même
    return end <= nowTime;
  }
  // ── APERÇU V2 (pur) : poste absent -> 'add' ; poste présent -> 'complete'
  // avec UNIQUEMENT les missions du modèle qu'il n'a jamais reçues (identifiant
  // mémorisé dans tplMissionIds / tplMissionId, ou texte identique pour les
  // semaines préparées avant la V2). Aucune mission existante n'est jamais
  // modifiée ni retirée : une mission supprimée à la main dans une semaine
  // réelle n'est pas réajoutée (son identifiant est mémorisé), une mission
  // retirée du modèle reste dans la semaine réelle (simplement signalée).
  // Configuration du jour : samedi, dimanche ou jour férié -> Soir week/JFL
  // seul (liste commune) ; sinon postes standards du jour.
  function _wtPreviewV2(days, tpl, weekKey, o, ctx) {
    const items = [];
    let inactive = 0;
    _wtDayIds().forEach(dayId => {
      const dateStr = ctx.dateFor(weekKey, dayId);
      const isToday = dateStr === ctx.todayStr;
      const list = days[dayId] || [];
      const weekend = WT_WEEKEND.indexOf(dayId) !== -1;
      const hol = (ctx.weekPast || dateStr < ctx.todayStr) ? '' : frHolidayOf(dateStr);
      const jflDay = weekend || !!hol;
      (tpl.columns || []).forEach(col => {
        const cell = (tpl.days && tpl.days[dayId] && tpl.days[dayId][col.key]) || { active: false };
        const isJfl = col.role === 'jfl';
        const custom = _wtIsCustom(col);
        let active;
        if (custom) {
          // Horaire personnalisé : jours choisis (week-end compris) ; jamais
          // appliqué s'il est archivé ; jour férié : seulement s'il est prévu.
          if (col.archived || cell.active !== true) { inactive++; return; }
          if (hol && !col.holidays) { items.push({ dayId, dateStr, columnKey: col.key, columnName: col.name, role: col.role, sourceShiftTemplateId: col.sourceShiftTemplateId || null, missionsCount: 0, action: 'skip', reason: 'holiday', holiday: hol }); return; }
          active = true;
        } else if (jflDay) {
          if (!isJfl) {
            if (hol && !weekend && cell.active) items.push({ dayId, dateStr, columnKey: col.key, columnName: col.name, role: col.role, sourceShiftTemplateId: col.sourceShiftTemplateId || null, missionsCount: 0, action: 'skip', reason: 'holiday', holiday: hol });
            else inactive++;
            return;
          }
          active = weekend ? cell.active === true : true;
        } else {
          if (isJfl) { inactive++; return; }
          active = cell.active === true;
        }
        if (!active) { inactive++; return; }
        const missions = _wtMissionsFor(tpl, dayId, col);
        const base = { dayId, dateStr, columnKey: col.key, columnName: col.name, role: col.role, sourceShiftTemplateId: col.sourceShiftTemplateId || null, missionsCount: missions.length };
        if (hol) base.holiday = hol;
        const skip = (reason, extra) => items.push(Object.assign(base, { action: 'skip', reason }, extra || {}));
        if (ctx.weekPast) return skip('past-week');
        if (dateStr < ctx.todayStr) return skip('past-day');
        if (isToday && o.skipToday) return skip('today-excluded');
        if (isToday) {
          const ended = _wtSlotEnded(col, ctx.nowTime);
          if (ended === null) return skip('today-no-schedule');
          if (ended) return skip('slot-ended');
        }
        // Rapprochement : horaire personnalisé UNIQUEMENT par sa source (clé
        // stable) ; postes Matin/Journée/Soir/JFL par source, rôle ou nom — en
        // ignorant les postes issus d'horaires personnalisés (« Soir rose »
        // n'est jamais pris pour le Soir).
        const same = custom
          ? list.filter(i => i.templateId === col.sourceShiftTemplateId)
          : list.filter(i => !_wtCustomInst(i) && (i.templateId === col.sourceShiftTemplateId || i.role === col.role || _wtRole(i.name) === col.role));
        if (!same.length) { items.push(Object.assign(base, { action: 'add', reason: 'absent', missionIds: missions.map(m => m.id) })); return; }
        const target = same[0];
        const tasks = target.tasks || [];
        // REMISE À PLAT (option replaceNotStarted — utilisée UNIQUEMENT par le script
        // de reconstruction, jamais par l'interface) : un poste d'un jour FUTUR, NON
        // commencé (aucune case cochée), non personnalisé (aucun déplacement) et sans
        // activité (note, photo, transfert) est REMPLACÉ par le poste du modèle ; son
        // identifiant, son ordre et son TECHNICIEN sont conservés. Toute autre
        // situation : rien n'est touché, le motif est signalé. Seuls les postes
        // préparés AVANT la V2 (sans provenance) sont concernés : un poste créé par
        // la V2 suit la règle R1 ci-dessous (une 2e reconstruction ne change rien).
        const hasProv = Array.isArray(target.tplMissionIds) || tasks.some(t => t.tplMissionId);
        if (o.replaceNotStarted && !hasProv) {
          const states = same.map(_wtInstanceState);
          if (states.indexOf('started') !== -1) return skip('started', { existingInstanceId: same[states.indexOf('started')].id });
          if (states.indexOf('completed') !== -1) return skip('completed', { existingInstanceId: same[states.indexOf('completed')].id });
          if (same.length > 1) return skip('duplicate-role', { existingInstanceId: target.id, duplicateIds: same.map(i => i.id) });
          const customized = tasks.some(t => t.movedFrom) || list.some(i => (i.tasks || []).some(t => t.movedFrom === target.id));
          if (customized) return skip('customized', { existingInstanceId: target.id });
          if (isToday) return skip('today-no-replace', { existingInstanceId: target.id });
          const act = ctx.actSets;
          if (!act) return skip('activity-unknown', { existingInstanceId: target.id });
          if (tasks.some(t => !act.covered.has(t.id))) return skip('activity-unknown', { existingInstanceId: target.id });
          const busy = tasks.some(t => { const k = dayId + '_' + target.id + '_' + t.id; return act.notes.has(k) || act.photos.has(k) || act.transfers.has(t.id); });
          if (busy) return skip('has-activity', { existingInstanceId: target.id });
          items.push(Object.assign(base, { action: 'replace', reason: 'not-started', existingInstanceId: target.id, missionIds: missions.map(m => m.id), previousTasks: tasks.map(t => t.text) }));
          return;
        }
        // R1 — PROVENANCE. Un poste créé par la V2 mémorise les missions du modèle
        // qu'il a reçues (tplMissionIds / tplMissionId) : une mission retirée ou
        // déplacée à la main n'est jamais réajoutée. Un poste SANS provenance
        // (préparé avant la V2, chargé à la main, copié d'une semaine ancienne) ne
        // permet PAS de savoir si une mission absente a été retirée volontairement :
        // comportement CONSERVATEUR — aucune mission n'y est ajoutée, les missions du
        // modèle absentes sont seulement signalées (notAdded).
        const hasProvenance = Array.isArray(target.tplMissionIds) || tasks.some(t => t.tplMissionId);
        // Tâches déplacées HORS de ce poste (movedFrom) : toujours considérées présentes.
        const movedOut = list.reduce((acc, i) => acc.concat((i.tasks || []).filter(t => t.movedFrom === target.id)), []);
        const received = new Set((target.tplMissionIds || []).concat(tasks.map(t => t.tplMissionId).filter(Boolean), movedOut.map(t => t.tplMissionId).filter(Boolean)));
        const texts = new Set(tasks.concat(movedOut).map(t => _wtNormText(t.text)));
        const fresh = missions.filter(m => !received.has(m.id));
        const missing = fresh.filter(m => !texts.has(_wtNormText(m.text)));
        const matched = fresh.filter(m => texts.has(_wtNormText(m.text))).map(m => m.id);
        // R5 — poste terminé (toutes les tâches cochées) qui recevrait une mission : il
        // redeviendra « en cours » ; signalé dans l'aperçu.
        const wasCompleted = tasks.length > 0 && tasks.every(t => t.done);
        const ids = new Set(missions.map(m => m.id));
        const removedFromModel = tasks.filter(t => t.tplMissionId && !ids.has(t.tplMissionId)).map(t => t.text);
        // Intitulé modifié dans le modèle après la préparation de la semaine : la
        // tâche réelle garde son ancien intitulé (jamais réécrite) — simplement signalé.
        const byId = {}; missions.forEach(m => { byId[m.id] = m; });
        const renamedInModel = tasks.filter(t => t.tplMissionId && byId[t.tplMissionId] && _wtNormText(byId[t.tplMissionId].text) !== _wtNormText(t.text))
          .map(t => ({ current: t.text, model: byId[t.tplMissionId].text }));
        const extra = { existingInstanceId: target.id, matchedIds: matched, removedFromModel, renamedInModel, hasProvenance };
        if (!missing.length) return skip('already-present', extra);
        if (!hasProvenance) return skip('legacy-not-completed', Object.assign(extra, { notAdded: missing.map(m => m.text) }));
        items.push(Object.assign(base, { action: 'complete', reason: 'missing-missions', missionIds: missing.map(m => m.id), missionsToAdd: missing.map(m => m.text), wasCompleted }, extra));
      });
    });
    const counts = { add: 0, complete: 0, replace: 0, skip: 0, inactive, missionsAdded: 0 };
    items.forEach(it => {
      counts[it.action]++;
      if (it.action === 'add') counts.missionsAdded += it.missionsCount;
      if (it.action === 'complete' || it.action === 'replace') counts.missionsAdded += it.missionIds.length;
    });
    return { weekKey, weekPast: ctx.weekPast, todayDateStr: ctx.todayStr, nowTime: ctx.nowTime, items, counts, v2: true };
  }

  function previewWeekTemplateApplication(weekDoc, tpl, weekKey, opts) {
    if (!isValidWeekKey(weekKey)) throw _wtErr('invalid-week-key', 'Semaine invalide : ' + weekKey);
    const o = opts || {};
    const todayStr = o.todayDateStr || _wtLocalDateStr();
    const nowTime = o.nowTime || _wtLocalTimeStr();
    const dateFor = o.dateForDay || ((wk, dayId) => window.MX.dateForWeekDay(wk, dayId));
    const todayWeekKey = o.todayWeekKey || window.MX.weekKeyOf(new Date(todayStr + 'T12:00:00'));
    const weekPast = weekKey < todayWeekKey;
    const act = o.activity || null;
    const actSets = act ? {
      notes: new Set(act.noteKeys || []), photos: new Set(act.photoKeys || []),
      transfers: new Set(act.transferTaskIds || []), covered: new Set(act.coveredTaskIds || []),
    } : null;
    const days = (weekDoc && weekDoc.days) || {};
    if (isWeekTemplateV2(tpl)) return _wtPreviewV2(days, tpl, weekKey, o, { todayStr, nowTime, dateFor, weekPast, actSets });
    const items = [];
    let inactive = 0;
    _wtDayIds().forEach(dayId => {
      const dateStr = dateFor(weekKey, dayId);
      const isToday = dateStr === todayStr;
      const list = days[dayId] || [];
      // Jours passés : les règles « semaine/jour passés » restent prioritaires.
      const hol = (weekPast || dateStr < todayStr) ? '' : frHolidayOf(dateStr);
      ((tpl && tpl.columns) || []).forEach(col => {
        let cell = (tpl.days && tpl.days[dayId] && tpl.days[dayId][col.key]) || { active: false, missions: [] };
        let cellDayId = dayId;
        // Jour férié : uniquement Soir week/JFL (configuration du samedi) ; les
        // créneaux standards ne sont jamais ajoutés (aucun créneau existant retiré).
        if (hol) {
          if (_wtRole(col.name) === 'jfl') {
            cellDayId = 'samedi';
            cell = (tpl.days && tpl.days.samedi && tpl.days.samedi[col.key]) || { active: false, missions: [] };
          } else if (cell.active) {
            items.push({ dayId, dateStr, columnKey: col.key, columnName: col.name, sourceShiftTemplateId: col.sourceShiftTemplateId || null, missionsCount: 0, action: 'skip', reason: 'holiday', holiday: hol });
            return;
          }
        }
        if (!cell.active) { inactive++; return; }
        const base = { dayId, dateStr, columnKey: col.key, columnName: col.name, sourceShiftTemplateId: col.sourceShiftTemplateId || null, missionsCount: (cell.missions || []).length, cellDayId };
        const skip = (reason, extra) => items.push(Object.assign(base, { action: 'skip', reason }, extra || {}));
        if (weekPast) return skip('past-week');
        if (dateStr < todayStr) return skip('past-day');
        // Lot 2 : journée en cours exclue sur demande (opts.skipToday). Les
        // techniciens y cochent leurs missions en direct (et hors ligne) avec
        // des écritures non transactionnelles de la liste du jour : ne pas
        // toucher à ce jour supprime tout risque d'écrasement croisé.
        if (isToday && o.skipToday) return skip('today-excluded');
        if (isToday) {
          const ended = _wtSlotEnded(col, nowTime);
          if (ended === null) return skip('today-no-schedule');
          if (ended) return skip('slot-ended');
        }
        // Même modèle d'origine OU même rôle (Matin/Journée/Soir/JFL) : un créneau
        // déjà présent ce jour-là n'est jamais dupliqué, même si son modèle
        // d'origine a été supprimé ou renommé.
        const colRole = _wtRole(col.name);
        const same = list.filter(i => i.templateId === col.sourceShiftTemplateId || (colRole && !_wtCustomInst(i) && _wtRole(i.name) === colRole));
        if (!same.length) { items.push(Object.assign(base, { action: 'add', reason: 'absent' })); return; }
        const states = same.map(_wtInstanceState);
        if (states.indexOf('started') !== -1) return skip('started', { existingInstanceId: same[states.indexOf('started')].id });
        if (states.indexOf('completed') !== -1) return skip('completed', { existingInstanceId: same[states.indexOf('completed')].id });
        const target = same[0];
        const customized = (target.tasks || []).some(t => t.movedFrom) ||
          list.some(i => (i.tasks || []).some(t => t.movedFrom === target.id));
        if (customized) return skip('customized', { existingInstanceId: target.id });
        if (!o.replaceNotStarted) return skip('already-present', { existingInstanceId: target.id });
        if (isToday) return skip('today-no-replace', { existingInstanceId: target.id });
        if (!actSets) return skip('activity-unknown', { existingInstanceId: target.id });
        const tasks = target.tasks || [];
        if (tasks.some(t => !actSets.covered.has(t.id))) return skip('activity-unknown', { existingInstanceId: target.id });
        const hasActivity = tasks.some(t => {
          const k = dayId + '_' + target.id + '_' + t.id;
          return actSets.notes.has(k) || actSets.photos.has(k) || actSets.transfers.has(t.id);
        });
        if (hasActivity) return skip('has-activity', { existingInstanceId: target.id });
        items.push(Object.assign(base, { action: 'replace', reason: 'not-started', existingInstanceId: target.id }));
      });
    });
    const counts = { add: 0, replace: 0, skip: 0, inactive };
    items.forEach(it => { counts[it.action]++; });
    return { weekKey, weekPast, todayDateStr: todayStr, nowTime, items, counts };
  }

  // Instances candidates à un remplacement (même source qu'une colonne du
  // modèle, jour futur). Sert à limiter les lectures d'activité au strict
  // nécessaire.
  function _wtReplaceCandidateTasks(weekDoc, tpl, weekKey, todayStr) {
    const out = [];
    const sources = new Set(((tpl && tpl.columns) || []).map(c => c.sourceShiftTemplateId));
    // V2 : un poste est aussi candidat par son RÔLE (postes préparés avant la V2,
    // issus d'autres modèles de créneaux).
    const v2 = isWeekTemplateV2(tpl);
    const roles = new Set(v2 ? ((tpl && tpl.columns) || []).filter(c => !_wtIsCustom(c)).map(c => c.role) : []);
    const days = (weekDoc && weekDoc.days) || {};
    _wtDayIds().forEach(dayId => {
      if (window.MX.dateForWeekDay(weekKey, dayId) <= todayStr) return;
      (days[dayId] || []).forEach(inst => {
        if (!sources.has(inst.templateId) && !(v2 && !_wtCustomInst(inst) && (roles.has(inst.role) || roles.has(_wtRole(inst.name))))) return;
        (inst.tasks || []).forEach(t => out.push({ dayId, instanceId: inst.id, taskId: t.id, key: dayId + '_' + inst.id + '_' + t.id }));
      });
    });
    return out;
  }
  // Activité EXTERNE à week_slots rattachée aux tâches (notes/signalements
  // config/notes, photos task_photos/{clé}, transferts transfers.taskId).
  // Lecture seule. Sert à l'aperçu (interface) ; l'application relit notes et
  // photos DANS sa transaction.
  async function _wtTransferTaskIds(taskIds) {
    const found = new Set();
    for (let i = 0; i < taskIds.length; i += 10) {
      const chunk = taskIds.slice(i, i + 10);
      const snap = await R.transfers().where('taskId', 'in', chunk).get();
      snap.docs.forEach(d => { const v = d.data().taskId; if (v) found.add(v); });
    }
    return found;
  }
  async function collectWeekActivity(weekKey, weekDoc, tpl, todayDateStr) {
    if (!isValidWeekKey(weekKey)) throw _wtErr('invalid-week-key', 'Semaine invalide : ' + weekKey);
    const cands = _wtReplaceCandidateTasks(weekDoc, tpl, weekKey, todayDateStr || _wtLocalDateStr());
    const notesSnap = await db.collection('config').doc('notes').get();
    const notes = notesSnap.exists ? (notesSnap.data() || {}) : {};
    const photoKeys = [];
    for (const c of cands) {
      const p = await db.collection('task_photos').doc(c.key).get();
      if (p.exists) photoKeys.push(c.key);
    }
    const transfers = await _wtTransferTaskIds(cands.map(c => c.taskId));
    return {
      noteKeys: cands.filter(c => notes[c.key]).map(c => c.key),
      photoKeys,
      transferTaskIds: Array.from(transfers),
      coveredTaskIds: cands.map(c => c.taskId),
    };
  }

  // withSource (V2) : chaque tâche mémorise sa mission d'origine (tplMissionId).
  function _wtTasksFromMissions(missions, withSource, startOrder) {
    const base = startOrder || 0;
    return (missions || []).slice().sort((a, b) => (a.order || 0) - (b.order || 0)).map((m, i) => {
      const t = { id: uuid(), text: m.text, order: base + i, done: false };
      if (m.category) t.category = m.category;
      if (withSource) t.tplMissionId = m.id;
      return t;
    });
  }

  // Écriture TRANSACTIONNELLE : le modèle est RE-VALIDÉ et le classement
  // RECALCULÉ dans la transaction, sur l'état le plus récent de
  // week_slots/{weekKey} — une case cochée par un technicien entre l'aperçu et
  // la confirmation fait passer son créneau en "ignoré" au lieu d'être
  // écrasée. Pour un remplacement, notes et photos sont relues dans la
  // transaction ; les transferts (requête, impossible en transaction web) sont
  // lus juste avant — toute tâche apparue entre-temps est classée
  // 'activity-unknown' (jamais remplacée). Seuls les jours réellement
  // concernés sont réécrits (days.{jour}, fusion des autres jours).
  // LIMITE CONNUE : les fonctions existantes de week_slots (cocher, affecter,
  // déplacer…) n'utilisent pas de transaction ; si l'une d'elles écrit APRÈS
  // cette transaction avec une liste lue AVANT, elle peut écraser les
  // créneaux ajoutés ici (risque préexistant, non traité dans ce lot).
  async function applyWeekTemplateToWeek(weekKey, weekLabel, templateId, opts, actor) {
    if (!isValidWeekKey(weekKey)) throw _wtErr('invalid-week-key', 'Semaine invalide : ' + weekKey);
    const o = opts || {};
    const todayStr = o.todayDateStr || _wtLocalDateStr();
    const nowTime = o.nowTime || _wtLocalTimeStr();
    if (weekKey < window.MX.weekKeyOf(new Date(todayStr + 'T12:00:00'))) {
      throw _wtErr('past-week', 'Impossible d\'appliquer un modèle à une semaine passée.');
    }
    const tplRef = R_WEEK_TPL().doc(templateId);
    const wkRef  = R_WEEK_SLOTS().doc(weekKey);
    const notesRef = db.collection('config').doc('notes');

    // Transferts lus AVANT la transaction (requête), seulement si un
    // remplacement est demandé.
    let preTransfers = null, preCovered = null;
    if (o.replaceNotStarted) {
      const tplPre = await tplRef.get();
      const wkPre = await wkRef.get();
      if (tplPre.exists) {
        const cands = _wtReplaceCandidateTasks(wkPre.exists ? wkPre.data() : null, tplPre.data(), weekKey, todayStr);
        preTransfers = await _wtTransferTaskIds(cands.map(c => c.taskId));
        preCovered = new Set(cands.map(c => c.taskId));
      }
    }

    const appliedAt = new Date().toISOString();
    let tplName = '';
    const result = await db.runTransaction(async tx => {
      const tplSnap = await tx.get(tplRef);
      if (!tplSnap.exists) throw _wtErr('not-found', 'Modèle de semaine introuvable.');
      const raw = tplSnap.data() || {};
      if (raw.archived === true) throw _wtErr('archived', 'Ce modèle est archivé : il ne peut pas être appliqué.');
      if (raw.active === false) throw _wtErr('inactive', 'Ce modèle est désactivé : activez-le avant de l\'appliquer.');
      // Lot 2 : version lue à l'aperçu (facultative, rétrocompatible). Si le
      // modèle a été modifié entre l'aperçu et la confirmation, l'application
      // est refusée au lieu d'appliquer un contenu que le responsable n'a pas vu.
      if (typeof o.expectedVersion === 'number') {
        const curVersion = typeof raw.version === 'number' ? raw.version : 0;
        if (curVersion !== o.expectedVersion) {
          throw _wtErr('version-conflict',
            'Ce modèle a été modifié depuis l\'aperçu' + (raw.updatedBy ? ' par ' + raw.updatedBy : '') + '. Recalculez l\'aperçu avant d\'appliquer.',
            { currentVersion: curVersion, expectedVersion: o.expectedVersion, updatedBy: raw.updatedBy || '' });
        }
      }
      let tpl;
      try { tpl = normalizeWeekTemplate(_wtClone(raw)); }
      catch (e) { throw _wtErr('invalid-week-template', 'Modèle invalide, application refusée : ' + e.message); }
      tplName = tpl.name;
      const wkSnap = await tx.get(wkRef);
      // Phase C3 : coches superposées (week_slot_checks) — un créneau coché
      // par un technicien reste reconnu comme « commencé » (jamais remplacé).
      const wscSnap = await tx.get(R_WSC().doc(weekKey));
      // wkDoc (valeur effective) sert au CLASSEMENT ; l'écriture repart du
      // document BRUT (wkRaw) : les coches restent dans week_slot_checks et
      // les créneaux non concernés sont réécrits octet pour octet.
      const wkDoc = wkSnap.exists ? _wtClone(_wsApplyChecks(wkSnap.data(), wscSnap.exists ? (wscSnap.data() || {}) : {}, weekKey, false)) : null;
      const wkRaw = wkSnap.exists ? _wtClone(wkSnap.data()) : null;

      let activity = null;
      if (o.replaceNotStarted && preTransfers) {
        const cands = _wtReplaceCandidateTasks(wkDoc, tpl, weekKey, todayStr);
        const notesSnap = await tx.get(notesRef);
        const notes = notesSnap.exists ? (notesSnap.data() || {}) : {};
        const photoKeys = [];
        for (const c of cands) {
          const p = await tx.get(db.collection('task_photos').doc(c.key));
          if (p.exists) photoKeys.push(c.key);
        }
        activity = {
          noteKeys: cands.filter(c => notes[c.key]).map(c => c.key),
          photoKeys,
          transferTaskIds: Array.from(preTransfers),
          // Tâches apparues après la lecture des transferts : non couvertes
          // -> 'activity-unknown' (jamais remplacées).
          coveredTaskIds: cands.filter(c => preCovered.has(c.taskId)).map(c => c.taskId),
        };
      }
      const preview = previewWeekTemplateApplication(wkDoc, tpl, weekKey, {
        todayDateStr: todayStr, nowTime, replaceNotStarted: !!o.replaceNotStarted, activity,
        skipToday: !!o.skipToday,
      });
      const todo = preview.items.filter(it => it.action !== 'skip');
      if (!todo.length) return Object.assign({ written: false }, preview);

      const colByKey = {};
      tpl.columns.forEach(c => { colByKey[c.key] = c; });
      const daysOut = {};
      const v2 = isWeekTemplateV2(tpl);
      todo.forEach(it => {
        if (!daysOut[it.dayId]) daysOut[it.dayId] = ((wkRaw && wkRaw.days && wkRaw.days[it.dayId]) || []).slice();
        const list = daysOut[it.dayId];
        const col = colByKey[it.columnKey];
        // V2 — poste déjà présent : ajout EN FIN de liste des seules missions
        // manquantes ; identifiant, technicien, horaires, ordre, tâches
        // existantes et coches du poste strictement conservés.
        if (it.action === 'complete') {
          const idx = list.findIndex(i => i.id === it.existingInstanceId);
          const prev = list[idx];
          const want = new Set(it.missionIds);
          const add = _wtMissionsFor(tpl, it.dayId, col).filter(m => want.has(m.id));
          const prevTasks = prev.tasks || [];
          const received = new Set((prev.tplMissionIds || []).concat(it.missionIds, it.matchedIds || []));
          list[idx] = Object.assign({}, prev, {
            tasks: prevTasks.concat(_wtTasksFromMissions(add, true, prevTasks.length)),
            tplMissionIds: Array.from(received),
          });
          return;
        }
        const missions = v2 ? _wtMissionsFor(tpl, it.dayId, col) : tpl.days[it.cellDayId || it.dayId][it.columnKey].missions;
        const fresh = {
          templateId: col.sourceShiftTemplateId,
          name: col.name, icon: col.icon || '', color: col.color || WT_DEFAULT_COLOR,
          start: col.start || '', end: col.end || '',
          tasks: _wtTasksFromMissions(missions, v2),
          weekTemplateId: templateId, weekTemplateName: tpl.name,
          appliedAt, appliedBy: actor || '',
        };
        if (v2) { fresh.role = col.role; fresh.tplMissionIds = missions.map(m => m.id); }
        if (it.action === 'replace') {
          const idx = list.findIndex(i => i.id === it.existingInstanceId);
          const prev = list[idx];
          // Identité, ordre et TECHNICIEN de l'instance remplacée conservés.
          list[idx] = Object.assign({}, fresh, { id: prev.id, order: prev.order || 0, userId: prev.userId || null, userName: prev.userName || '' });
        } else {
          list.push(Object.assign({}, fresh, { id: uuid(), order: list.length, userId: null, userName: '' }));
        }
      });
      const payload = { weekKey, weekLabel: weekLabel || (wkDoc && wkDoc.weekLabel) || weekKey, days: daysOut, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' };
      if (!wkDoc) payload.createdAt = FV.serverTimestamp();
      tx.set(wkRef, payload, { merge: true });
      return Object.assign({ written: true }, preview);
    });
    if (result.written) {
      addLog({
        workerName: actor || '', action: 'week_template_apply',
        taskText: 'Modèle de semaine « ' + tplName + ' » appliqué à ' + weekKey + ' : ' +
          result.counts.add + ' ajout(s), ' + (result.v2 ? (result.counts.complete + ' poste(s) complété(s), ' + result.counts.missionsAdded + ' mission(s) ajoutée(s), ') : '') +
          result.counts.replace + ' remplacement(s), ' + result.counts.skip + ' ignoré(s)',
      }).catch(() => {});
    }
    return result;
  }

  const R_ABS = () => db.collection('absences');

  function listenAbsences(cb) {
    _unsub.absences = R_ABS().orderBy('from', 'asc').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.absences;
  }
  async function addAbsence(data) {
    await R_ABS().add({ ...data, validated: false, createdAt: FV.serverTimestamp() });
  }
  async function validateAbsence(id) {
    await R_ABS().doc(id).update({ validated: true });
  }
  async function deleteAbsence(id) {
    await R_ABS().doc(id).delete();
  }

  // ── ADMIN JOURNAL ──
  const R_AJRN = () => db.collection('admin_journal');

  function listenAdminJournal(cb) {
    return R_AJRN().orderBy('ts', 'desc').limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }
  async function addAdminJournal(data) {
    const actor = window.MX.state.adminUser
      ? (window.MX.state.adminUser.email || 'admin').split('@')[0]
      : (window.MX.state.currentUser ? window.MX.state.currentUser.name : 'Système');
    await R_AJRN().add({ ...data, user: actor, ts: FV.serverTimestamp() });
  }
  async function clearAdminJournal() {
    const snap = await R_AJRN().limit(500).get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
  }

  // ── DAILY CLAIMS (auto-attribution per date) ──
  function listenDailyClaims(dateStr, cb) {
    if (_unsub.daily_claims) _unsub.daily_claims();
    _unsub.daily_claims = db.collection('daily_claims').doc(dateStr).onSnapshot(snap => {
      cb(snap.exists ? snap.data() : {});
    });
    return _unsub.daily_claims;
  }
  async function setDailyClaim(dateStr, slot, name, lockedBy) {
    await db.collection('daily_claims').doc(dateStr).set(
      { [slot]: { name: name || "", lockedBy: lockedBy || "" } },
      { merge: true }
    );
  }
  async function clearDailyClaim(dateStr, slot) {
    await db.collection('daily_claims').doc(dateStr).set(
      { [slot]: { name: "", lockedBy: "" } },
      { merge: true }
    );
  }

  // ── HISTORY PURGE (30-day limit) ──
  async function purgeOldHistory() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const ts   = firebase.firestore.Timestamp.fromDate(cutoff);
    const snap = await db.collection('weekHistory').where('archivedAt', '<', ts).get();
    if (snap.empty) return 0;
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    return snap.size;
  }

  // ── BIBLE PERMISSIONS ──
  async function getBiblePermissions() {
    const snap = await db.collection('config').doc('bible_permissions').get();
    return snap.exists ? snap.data() : {};
  }
  async function setBiblePermissions(data) {
    await db.collection('config').doc('bible_permissions').set(data);
  }

  // ── GAMES CONFIG ──
  async function getGamesConfig() {
    const snap = await db.collection('config').doc('games_config').get();
    return snap.exists ? snap.data() : null;
  }
  async function setGamesConfig(data) {
    await db.collection('config').doc('games_config').set(data, { merge: true });
  }

  // ── ADMIN SESSION VERSION (révocation forcée des sessions admin) ──
  // Lecture : tout admin (auth.js, au login + vérif périodique).
  // Écriture : réservée au super-admin côté règles (firestore.rules) —
  // ce n'est PAS ce module qui fait respecter la restriction.
  async function getAdminSessionVersion() {
    const snap = await db.collection('config').doc('adminSession').get();
    // 0 par défaut (pas 1) : cohérent avec FieldValue.increment(1) appliqué
    // à un champ absent (part de 0), pour que le tout premier
    // forceAdminLogout() sur un document inexistant (0 → 1) soit bien
    // détecté par les admins dont la version locale de référence est
    // encore ce même défaut.
    return snap.exists && typeof snap.data().version === 'number' ? snap.data().version : 0;
  }
  async function forceAdminLogout() {
    const ref = db.collection('config').doc('adminSession');
    await ref.set({ version: FV.increment(1) }, { merge: true });
    // Relit la valeur réelle après incrémentation : l'appelant (auth.js) en
    // a besoin pour que le super-admin adopte immédiatement la nouvelle
    // version et ne se déconnecte pas lui-même à sa propre action.
    const snap = await ref.get();
    return snap.exists && typeof snap.data().version === 'number' ? snap.data().version : 0;
  }

  // ── HOTEL CONFIG ──
  async function getHotelConfig() {
    const snap = await db.collection('config').doc('hotel_config').get();
    return snap.exists ? snap.data() : {};
  }
  async function saveHotelConfig(data) {
    await db.collection('config').doc('hotel_config').set(data, { merge: true });
  }
  // Bannière Hero de l'Accueil — même idiome que uploadPlanningImage (Storage
  // déjà utilisé pour le planning/les annonces, aucune nouvelle architecture).
  async function uploadHeroBanner(file) {
    if (!storage) throw new Error("Firebase Storage non disponible");
    const { uuid } = window.MX;
    const ref = storage.ref(`hero_banner/${uuid()}.jpg`);
    return await new Promise((resolve, reject) => {
      var done = false;
      var timer = setTimeout(function() {
        if (!done) { done = true; reject(new Error("Upload timeout")); }
      }, 60000);
      const task = ref.put(file, { contentType: "image/jpeg" });
      task.on('state_changed', null,
        err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
        async () => { if (!done) { done = true; clearTimeout(timer); resolve(await task.snapshot.ref.getDownloadURL()); } }
      );
    });
  }
  // Suppression best-effort d'une ancienne image de bannière — n'échoue
  // jamais bruyamment (blob orphelin non bloquant), seulement journalisé.
  async function deleteHeroBannerImage(url) {
    if (!storage || !url) return;
    try { await storage.refFromURL(url).delete(); }
    catch (e) { console.warn('[HeroBanner] Échec suppression ancienne image Storage (non bloquant) :', e); }
  }

  // ── VERSIONS ──
  async function getVersions() {
    const snap = await db.collection('config').doc('versions').get();
    return snap.exists ? snap.data() : null;
  }
  async function saveVersions(data) {
    await db.collection('config').doc('versions').set(data);
  }

  // ── MAINTENANCE ──
  function listenMaintenance(cb) {
    return db.collection('config').doc('maintenance')
      .onSnapshot(snap => cb(snap.exists ? snap.data() : null));
  }
  async function saveMaintenance(data) {
    await db.collection('config').doc('maintenance').set(data, { merge: true });
  }
  async function logDeploy(data) {
    await db.collection('config').doc('maintenance')
      .collection('deploy_log').add(Object.assign({ ts: FV.serverTimestamp() }, data));
  }
  function listenDeployLog(cb) {
    return db.collection('config').doc('maintenance')
      .collection('deploy_log')
      .orderBy('ts', 'desc').limit(30)
      .onSnapshot(snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))));
  }

  // ── VISIBILITÉ DES MODULES (Super Admin) ──
  // Doc config/navigation_visibility : { <itemId>: { tech: bool, responsable: bool } }.
  // Écriture réservée au Super Admin côté firestore.rules — voir
  // assets/js/pages/nav-visibility.js pour la page d'édition et
  // assets/js/app.js (buildNav) pour la consommation.
  function listenNavVisibility(cb) {
    return db.collection('config').doc('navigation_visibility')
      .onSnapshot(snap => cb(snap.exists ? snap.data() : null), () => cb(null));
  }
  async function saveNavVisibility(data, actor) {
    await db.collection('config').doc('navigation_visibility').set(
      Object.assign({}, data, { updatedAt: FV.serverTimestamp(), updatedBy: actor || '' }),
      { merge: true }
    );
  }

  // ── INTERVENTIONS — MASQUAGE AUTOMATIQUE DES TERMINÉES ──
  // Doc config/interventions_display : { hideCompletedAfterHours: int 1..720,
  // updatedAt, updatedBy }. Lecture libre ; écriture réservée aux
  // responsables (rôle relu en direct) et administrateurs côté
  // firestore.rules. Absent → délai par défaut (6 h, voir int-autohide.js).
  // Ne touche JAMAIS aux interventions elles-mêmes ni à leur completedAt.
  function listenInterventionsDisplay(cb) {
    return db.collection('config').doc('interventions_display')
      .onSnapshot(snap => cb(snap.exists ? snap.data() : null), () => cb(null));
  }
  async function saveInterventionsDisplay(hours, actor) {
    await db.collection('config').doc('interventions_display').set(
      { hideCompletedAfterHours: hours, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' },
      { merge: true }
    );
  }

  // ── NOTIFICATIONS ──
  const R_NOTIFS = () => db.collection('notifications');

  function listenNotifications(cb) {
    if (_unsub.notifications) _unsub.notifications();
    _unsub.notifications = R_NOTIFS()
      .orderBy('createdAt', 'desc')
      .limit(150)
      .onSnapshot(snap => {
        cb(snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(n => !n.archived));
      });
    return _unsub.notifications;
  }

  // Sécurisation phase A (firestore.rules, notifications) :
  //   • création réservée à une session applicative (PIN ou Administrateur) —
  //     sans elle (session anonyme avant le PIN), rien n'est tenté ;
  //   • notification « pour tous » (userId 'all') : l'état lu / archivé est
  //     PERSONNEL — chacun ajoute son identifiant à readBy / archivedBy, sans
  //     jamais modifier l'état des autres ; « supprimer » la masque pour soi ;
  //   • notification personnelle : lue / archivée / supprimée par son
  //     destinataire (règles : nom de SA fiche).
  // Identifiant personnel = celui que vérifient les règles : identifiant de
  // fiche (session PIN) ou uid de l'Administrateur.
  function notifReaderKey() {
    const st = (window.MX && window.MX.state) || {};
    if (st.currentUser && st.currentUser.id) return st.currentUser.id;
    if (st.adminUser && typeof auth !== 'undefined' && auth.currentUser) return auth.currentUser.uid;
    return null;
  }
  function _isBroadcast(n) { return !!n && n.userId === 'all'; }
  // État vu par l'utilisateur courant (lu / archivé) d'une notification brute.
  function notifStateFor(n, key) {
    if (!_isBroadcast(n)) return { read: n.read === true, archived: n.archived === true };
    const rb = Array.isArray(n.readBy) ? n.readBy : [];
    const ab = Array.isArray(n.archivedBy) ? n.archivedBy : [];
    return {
      read: n.read === true || (!!key && rb.indexOf(key) >= 0),
      archived: n.archived === true || (!!key && ab.indexOf(key) >= 0),
    };
  }
  async function _notifDoc(id, n) {
    if (n && n.userId) return n;
    const snap = await R_NOTIFS().doc(id).get();
    return snap.exists ? snap.data() : null;
  }

  async function createNotification(data) {
    if (!notifReaderKey()) return; // aucune session applicative : refusé par les règles
    const { key, ...rest } = data;
    if (key) {
      const ref = R_NOTIFS().doc(key);
      const snap = await ref.get();
      if (snap.exists) return;
      await ref.set({ ...rest, read: false, archived: false, createdAt: FV.serverTimestamp() });
    } else {
      await R_NOTIFS().add({ ...rest, read: false, archived: false, createdAt: FV.serverTimestamp() });
    }
  }

  // n (facultatif) : la notification déjà en mémoire, pour éviter une relecture.
  async function markNotificationRead(id, n) {
    const d = await _notifDoc(id, n);
    if (!d) return;
    if (_isBroadcast(d)) {
      const k = notifReaderKey();
      if (!k) return;
      await R_NOTIFS().doc(id).update({ readBy: FV.arrayUnion(k) });
    } else {
      await R_NOTIFS().doc(id).update({ read: true });
    }
  }

  // userId : NOM du destinataire des notifications personnelles (même
  // identification que le filtre app.js:onUpdate — nom du technicien, ou
  // préfixe de l'e-mail pour l'Administrateur) ; null : « pour tous » seules.
  // Échec : erreur de la première écriture refusée, avec failed / total.
  async function markAllNotificationsRead(userId) {
    const k = notifReaderKey();
    // Mêmes notifications que l'écouteur (150 plus récentes) : les « pour
    // tous » restent read == false (état personnel dans readBy), une requête
    // sur read == false grossirait sans fin. Écritures INDIVIDUELLES (pas de
    // lot) : chaque requête reste sous la limite d'accès des règles.
    const snap = await R_NOTIFS().orderBy('createdAt', 'desc').limit(150).get();
    const ops = [];
    snap.docs.forEach(d => {
      const n = d.data();
      if (_isBroadcast(n)) {
        const s = k ? notifStateFor(n, k) : null;
        if (s && !s.read && !s.archived) ops.push(d.ref.update({ readBy: FV.arrayUnion(k) }));
      } else if (userId && n.userId === userId && n.read !== true && n.archived !== true) {
        ops.push(d.ref.update({ read: true }));
      }
    });
    const res = await Promise.allSettled(ops);
    const failed = res.filter(r => r.status === 'rejected');
    if (failed.length) {
      const e = failed[0].reason || new Error('échec');
      e.failed = failed.length;
      e.total = ops.length;
      throw e;
    }
    return { total: ops.length };
  }

  async function deleteNotification(id, n) {
    const d = await _notifDoc(id, n);
    if (!d) return;
    if (_isBroadcast(d)) return archiveNotification(id, d); // masquée pour soi seulement
    await R_NOTIFS().doc(id).delete();
  }

  async function archiveNotification(id, n) {
    const d = await _notifDoc(id, n);
    if (!d) return;
    if (_isBroadcast(d)) {
      const k = notifReaderKey();
      if (!k) return;
      await R_NOTIFS().doc(id).update({ archivedBy: FV.arrayUnion(k) });
    } else {
      await R_NOTIFS().doc(id).update({ archived: true });
    }
  }

  // ── BIBLE ARTICLES (one-time read for admin stats) ──
  async function getRecentBibleArticles() {
    const snap = await R_BIBLE_ART().orderBy('updatedAt', 'desc').limit(500).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  // ── PLAYER MANAGEMENT ──
  async function adjustPlayerXP(userId, amount) {
    await R_RUSERS().doc(userId).set({ xp: FV.increment(amount), lastActivity: FV.serverTimestamp() }, { merge: true });
  }
  async function resetPlayerProfile(userId) {
    const [achSnap, hstSnap] = await Promise.all([
      R_GACHIEV().where('userId', '==', userId).get(),
      R_RHIST().where('userId', '==', userId).limit(500).get()
    ]);
    const batch = db.batch();
    achSnap.docs.forEach(d => batch.delete(d.ref));
    hstSnap.docs.forEach(d => batch.delete(d.ref));
    batch.set(R_RUSERS().doc(userId), { points: 0, xp: 0, lastActivity: FV.serverTimestamp() });
    await batch.commit();
  }

  // ── BADGES PROFESSIONNELS ──
  const R_BADGES     = () => db.collection('badges');
  const R_USR_BADGES = () => db.collection('user_badges');

  function listenBadges(cb) {
    _unsub.badges = R_BADGES().orderBy('priority').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return _unsub.badges;
  }

  function listenUserBadges(cb) {
    _unsub.user_badges = R_USR_BADGES().onSnapshot(snap => {
      const map = {};
      snap.docs.forEach(d => {
        const data = d.data();
        if (!map[data.userName]) map[data.userName] = [];
        map[data.userName].push({ id: d.id, ...data });
      });
      cb(map);
    });
    return _unsub.user_badges;
  }

  async function addBadge(data)        { const ref = await R_BADGES().add(data); return ref.id; }
  async function updateBadge(id, data) { await R_BADGES().doc(id).update(data); }
  async function deleteBadge(id) {
    const batch = db.batch();
    const assigned = await R_USR_BADGES().where('badgeId', '==', id).get();
    assigned.docs.forEach(d => batch.delete(d.ref));
    batch.delete(R_BADGES().doc(id));
    await batch.commit();
  }

  async function assignBadge(badgeId, userName, badgeName, assignedBy) {
    const existing = await R_USR_BADGES().where('badgeId', '==', badgeId).where('userName', '==', userName).get();
    if (!existing.empty) return;
    await R_USR_BADGES().add({ badgeId, userName, badgeName, assignedBy, assignedAt: FV.serverTimestamp() });
  }

  async function removeUserBadge(userBadgeId) {
    await R_USR_BADGES().doc(userBadgeId).delete();
  }

  async function getUserBadges(userName) {
    const snap = await R_USR_BADGES().where('userName', '==', userName).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  const _DEFAULT_BADGES = [
    { name: 'Responsable',              icon: '👑', color: '#F59E0B', border: '#F59E0B', desc: 'Responsable d\'équipe',          mode: 'role',   active: true, priority: 1  },
    { name: 'Administrateur',           icon: '🛡',  color: '#3B82F6', border: '#3B82F6', desc: 'Administrateur système',         mode: 'role',   active: true, priority: 2  },
    { name: 'Contributeur Bible',       icon: '📖', color: '#10B981', border: '#10B981', desc: '50 documents contribués',        mode: 'auto',   active: true, priority: 3  },
    { name: 'Expert Documentation',     icon: '📚', color: '#6366F1', border: '#6366F1', desc: '200 documents contribués',       mode: 'auto',   active: true, priority: 4  },
    { name: 'Expert Chaufferie',        icon: '🔥', color: '#EF4444', border: '#EF4444', desc: 'Spécialiste chaufferie',         mode: 'manual', active: true, priority: 5  },
    { name: 'Expert Électricité',       icon: '⚡', color: '#F59E0B', border: '#F59E0B', desc: 'Spécialiste électricité',        mode: 'manual', active: true, priority: 6  },
    { name: 'Expert Plomberie',         icon: '🚿', color: '#0EA5E9', border: '#0EA5E9', desc: 'Spécialiste plomberie',          mode: 'manual', active: true, priority: 7  },
    { name: 'Expert Climatisation',     icon: '❄',  color: '#06B6D4', border: '#06B6D4', desc: 'Spécialiste climatisation',      mode: 'manual', active: true, priority: 8  },
    { name: 'Gestionnaire Stock',       icon: '📦', color: '#8B5CF6', border: '#8B5CF6', desc: 'Gestion des stocks',             mode: 'manual', active: true, priority: 9  },
    { name: 'Référent Hôtel',           icon: '🏨', color: '#D946EF', border: '#D946EF', desc: 'Référent établissement',         mode: 'manual', active: true, priority: 10 },
    { name: 'Technicien Polyvalent',    icon: '🔧', color: '#84CC16', border: '#84CC16', desc: '1000+ interventions terminées',  mode: 'auto',   active: true, priority: 11 },
    { name: 'Astreinte',                icon: '🚨', color: '#EF4444', border: '#EF4444', desc: 'Permanence d\'astreinte active', mode: 'manual', active: true, priority: 12 },
    { name: 'Formateur',                icon: '🎓', color: '#0EA5E9', border: '#0EA5E9', desc: 'Formateur d\'équipe',             mode: 'manual', active: true, priority: 13 },
    { name: 'Ancien de l\'établissement', icon: '🏅', color: '#F59E0B', border: '#F59E0B', desc: 'Ancienneté et expérience',    mode: 'manual', active: true, priority: 14 }
  ];

  // LOT 0 — badges par défaut, uniquement si la collection est vide (base
  // existante : rien ne change). Identifiants FIXES (« default-<nom> ») créés
  // dans une transaction, seulement s'ils sont absents : deux démarrages
  // simultanés créent les MÊMES documents (aucun doublon, aucun écrasement).
  function _defaultDocId(prefix, label) {
    return prefix + String(label || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  }
  async function _createIfAbsent(entries) {
    await db.runTransaction(async tx => {
      const snaps = [];
      for (const [ref] of entries) snaps.push(await tx.get(ref));
      entries.forEach(([ref, data], i) => { if (!snaps[i].exists) tx.set(ref, data); });
    });
  }
  async function initDefaultBadges() {
    const snap = await R_BADGES().limit(1).get();
    if (!snap.empty) return;
    await _createIfAbsent(_DEFAULT_BADGES.map(b => [R_BADGES().doc(_defaultDocId('default-', b.name)), b]));
  }

  // ── GESTION SEMAINE TECH — modèles par défaut ────────────────────────────
  // Les horaires historiques (Matin/Journée/Soir) sont conservés comme
  // données INITIALES du nouveau système de modèles, réutilisant les mêmes
  // libellés/émojis que MX.SLOTS et les mêmes tâches par défaut que MX.DEFT
  // (helpers.js) — aucun contenu inventé, uniquement porté dans la nouvelle
  // structure.
  //
  // Vérification INDIVIDUELLE par modèle standard (champ stable
  // isDefaultSeed, jamais par name) : un responsable qui renomme "Matin"
  // en autre chose, ou change son icône/couleur/horaire, ne doit jamais
  // provoquer la recréation d'un doublon — seul isDefaultSeed identifie
  // un modèle standard, name/icon/color/start/end restent librement
  // modifiables sans perdre ce statut. Ne crée QUE les modèles standards
  // manquants ; n'écrase jamais un modèle déjà présent.
  //
  // Résilience : une erreur Firestore ici (ex. règles pas encore
  // déployées) est journalisée via _fsError comme les autres listeners,
  // mais ne doit JAMAIS interrompre la suite de l'init() de app.js —
  // setupListeners() (tâches, utilisateurs, missions...) doit continuer
  // à s'exécuter même si ce seed échoue.
  async function initShiftTemplateDefaults() {
    const DEFT = (window.MX && window.MX.DEFT) || {};
    const mk = (text, i) => ({ id: uuid(), text, order: i });
    const defaults = [
      { isDefaultSeed: 'matin',   name: 'Matin',   icon: '☀️', color: '#FDE047', start: '08:00', end: '16:33', active: true, order: 0, tasks: (DEFT.matin   || []).map(mk) },
      { isDefaultSeed: 'journee', name: 'Journée', icon: '🌤',  color: '#3B82F6', start: '10:00', end: '18:33', active: true, order: 1, tasks: (DEFT.journee || []).map(mk) },
      { isDefaultSeed: 'soir',    name: 'Soir',    icon: '🌙', color: '#EF4444', start: '13:00', end: '21:33', active: true, order: 2, tasks: (DEFT.soir    || []).map(mk) },
    ];
    try {
      const snap = await R_SHIFT_TPL().get();
      const existingSeeds = new Set(snap.docs.map(d => d.data().isDefaultSeed).filter(Boolean));
      const missing = defaults.filter(t => !existingSeeds.has(t.isDefaultSeed));
      if (!missing.length) return;
      // LOT 0 — identifiant FIXE par modèle par défaut (« default-matin »…),
      // créé dans une transaction seulement s'il est absent : deux démarrages
      // simultanés ne créent plus deux fois le même créneau, et un document
      // existant n'est jamais écrasé. Comportement fonctionnel INCHANGÉ : un
      // modèle par défaut absent (ex. supprimé) est recréé au démarrage, comme avant.
      await _createIfAbsent(missing.map(t => [R_SHIFT_TPL().doc('default-' + t.isDefaultSeed), Object.assign({}, t, { createdAt: FV.serverTimestamp() })]));
    } catch (e) {
      _fsError('shift_templates')(e);
      // LOT 0 : l'échec remonte à app.js (_runInit), qui le journalise, ne
      // bloque pas le démarrage et retente au prochain changement de session.
      throw e;
    }
  }

  // ── ROLES (MÉTIERS) ──
  const R_ROLES = () => db.collection('roles');

  function listenRoles(cb) {
    return R_ROLES().orderBy('order').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }

  async function addRole(data) {
    const { id: specId, ...rest } = data;
    const payload = { ...rest, createdAt: FV.serverTimestamp() };
    if (specId) {
      const ref  = R_ROLES().doc(specId);
      const snap = await ref.get();
      if (!snap.exists) await ref.set(payload);
      return specId;
    }
    const ref = await R_ROLES().add(payload);
    return ref.id;
  }

  async function updateRole(id, data) { await R_ROLES().doc(id).update(data); }
  async function deleteRole(id)       { await R_ROLES().doc(id).delete(); }

  // ── ALERT RULES (custom alert conditions) ──
  const R_ALERT_RULES = () => db.collection('alert_rules');
  const R_TRIG        = () => db.collection('triggered_alerts');

  function listenAlertRules(cb) {
    console.log('[DB] listenAlertRules: attaching snapshot listener on alert_rules');
    return R_ALERT_RULES().onSnapshot(snap => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      console.log('[DB] listenAlertRules: snapshot received,', list.length, 'alert(s)', list);
      cb(list);
    }, err => {
      console.error('[DB] listenAlertRules: snapshot error', err);
    });
  }

  async function addAlertRule(data) {
    console.log('[DB] addAlertRule: saving rule', data);
    const ref = await R_ALERT_RULES().add({ ...data, createdAt: FV.serverTimestamp() });
    console.log('[DB] addAlertRule: saved with id', ref.id);
    return ref.id;
  }

  async function updateAlertRule(id, data) { await R_ALERT_RULES().doc(id).update(data); }
  async function deleteAlertRule(id)        { await R_ALERT_RULES().doc(id).delete(); }

  function listenTriggeredAlerts(dateKey, cb) {
    return R_TRIG().where('dateKey', '==', dateKey).orderBy('ts', 'desc').onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('triggered_alerts'));
  }

  // One stable document per rule per day (doc id = `${ruleId}_${dateKey}`) — a rule
  // re-firing within its cooldown window updates the SAME document instead of
  // creating a new one, so a recurring condition never piles up duplicate alerts.
  async function createTriggeredAlert(data) {
    const key = `${data.ruleId}_${data.dateKey}`;
    return R_TRIG().doc(key).set({ ...data, status: 'active', ts: FV.serverTimestamp() }, { merge: true });
  }

  async function resolveTriggeredAlert(ruleId, dateKey) {
    const key = `${ruleId}_${dateKey}`;
    await R_TRIG().doc(key).update({ status: 'resolved', resolvedAt: FV.serverTimestamp() }).catch(() => {});
  }

  async function acknowledgeAlert(id) {
    await R_TRIG().doc(id).update({ acknowledged: true });
  }

  async function clearTodayAlerts(dateKey) {
    const snap  = await R_TRIG().where('dateKey', '==', dateKey).get();
    const batch = db.batch();
    snap.docs.forEach(d => batch.delete(d.ref));
    return batch.commit();
  }

  // ── CONFIGURATION DES ALERTES — moteur v2 ──
  // Règles (alert_rules_v2) + audit (alert_rules_audit) écrits dans le MÊME
  // lot ; alertes (supervision_alerts) créées uniquement par le serveur, le
  // navigateur ne fait que changer leur état. Droits : firestore.rules.
  const R_RULES_V2 = () => db.collection('alert_rules_v2');
  const R_SUP_ALERTS = () => db.collection('supervision_alerts');
  function _alertActor() {
    const st = (window.MX && window.MX.state) || {};
    if (st.currentUser) return { name: st.currentUser.name || '', userId: st.currentUser.id || '' };
    if (st.adminUser)   return { name: st.adminUser.email || 'Administrateur', userId: '' };
    return { name: '', userId: '' };
  }
  function listenAlertRulesV2(cb, onError) {
    return R_RULES_V2().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('alert_rules_v2')(err); if (onError) onError(err); });
  }
  function _auditDoc(ruleId, ruleName, action, changes) {
    const a = _alertActor();
    return { ruleId: ruleId, ruleName: ruleName || '', action: action, changes: changes || {}, at: FV.serverTimestamp(), byName: a.name, byUserId: a.userId };
  }
  // rule : règle NORMALISÉE (alert-rules-core.js:normalizeRule). id absent →
  // création. changes : différences à tracer (calculées par l'appelant).
  async function saveAlertRuleV2(id, rule, changes, fromLegacyId) {
    const a = _alertActor();
    const batch = db.batch();
    const ref = id ? R_RULES_V2().doc(id) : R_RULES_V2().doc();
    const data = Object.assign({}, rule, { updatedAt: FV.serverTimestamp(), updatedBy: a.name });
    if (id) {
      batch.update(ref, data);
    } else {
      data.createdAt = FV.serverTimestamp();
      data.createdBy = a.name;
      if (fromLegacyId) data.fromLegacyId = String(fromLegacyId);
      batch.set(ref, data);
    }
    batch.set(db.collection('alert_rules_audit').doc(), _auditDoc(ref.id, rule.name, id ? 'update' : 'create', changes));
    await batch.commit();
    return ref.id;
  }
  async function setAlertRuleV2Active(id, name, active) {
    const a = _alertActor();
    const batch = db.batch();
    batch.update(R_RULES_V2().doc(id), { active: !!active, updatedAt: FV.serverTimestamp(), updatedBy: a.name });
    batch.set(db.collection('alert_rules_audit').doc(), _auditDoc(id, name, active ? 'activate' : 'deactivate', {}));
    await batch.commit();
  }
  async function deleteAlertRuleV2(id, name) {
    const batch = db.batch();
    batch.delete(R_RULES_V2().doc(id));
    batch.set(db.collection('alert_rules_audit').doc(), _auditDoc(id, name, 'delete', {}));
    await batch.commit();
  }
  function listenAlertRulesAudit(cb) {
    return db.collection('alert_rules_audit').orderBy('at', 'desc').limit(50).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('alert_rules_audit'));
  }
  // Responsable : alertes récentes (toutes) ; technicien : uniquement celles
  // qui le visent (requête array-contains, exigée par les règles).
  function listenSupervisionAlerts(cb, opts) {
    const o = opts || {};
    let q = R_SUP_ALERTS();
    if (o.userId) q = q.where('targetUserIds', 'array-contains', o.userId).limit(100);
    else q = q.orderBy('createdAt', 'desc').limit(200);
    return q.onSnapshot(snap => {
      const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => ((b.createdAt && b.createdAt.seconds) || 0) - ((a.createdAt && a.createdAt.seconds) || 0));
      cb(list);
    }, err => { _fsError('supervision_alerts')(err); if (o.onError) o.onError(err); });
  }
  async function setSupervisionAlertStatus(id, status, note) {
    const a = _alertActor();
    const by = a.name || 'Utilisateur';
    const upd = {
      status: status, updatedAt: FV.serverTimestamp(), updatedBy: by,
      events: FV.arrayUnion({ status: status, by: by, atMs: Date.now(), note: String(note || '').slice(0, 200) }),
    };
    if (status === 'vue') upd.seenAt = FV.serverTimestamp();
    if (status === 'resolue') { upd.resolvedAt = FV.serverTimestamp(); upd.resolvedBy = by; upd.resolutionNote = String(note || '').slice(0, 300); }
    if (status === 'ignoree') { upd.ignoredAt = FV.serverTimestamp(); upd.ignoredBy = by; }
    await R_SUP_ALERTS().doc(id).update(upd);
  }
  function listenAlertsV2Config(cb) {
    return db.collection('config').doc('alerts_v2').onSnapshot(snap => {
      cb(snap.exists ? snap.data() : { enabled: false });
    }, _fsError('config/alerts_v2'));
  }
  async function setAlertsV2Enabled(enabled) {
    const a = _alertActor();
    const batch = db.batch();
    batch.set(db.collection('config').doc('alerts_v2'), { enabled: !!enabled, updatedAt: FV.serverTimestamp(), updatedBy: a.name });
    batch.set(db.collection('alert_rules_audit').doc(), _auditDoc('engine', 'Moteur v2', enabled ? 'engine_on' : 'engine_off', {}));
    await batch.commit();
  }
  // Éléments sélectionnables dans l'éditeur de règle (lecture ponctuelle) :
  // modèles de créneaux (et leurs tâches), compteurs, installations et
  // zones thermiques. Une source illisible n'empêche pas les autres.
  async function getAlertRuleSources() {
    const safe = (p) => p.then(s => s.docs.map(d => ({ id: d.id, ...d.data() }))).catch(e => { console.warn('[DB] getAlertRuleSources', e && e.code); return []; });
    const [templates, meters, circuits, rooms] = await Promise.all([
      safe(R_SHIFT_TPL().get()), safe(db.collection('cso_meters').get()),
      safe(db.collection('heating_circuits').get()), safe(db.collection('heating_rooms').get()),
    ]);
    return { templates, meters, circuits: circuits.filter(c => !c.archived), rooms: rooms.filter(r => !r.archived) };
  }
  // Simulation côté serveur (fonction simulateAlertRule) — aucune écriture.
  function simulateAlertRule(rule) {
    const fns = window.MX && window.MX.Functions;
    if (!(fns && fns.httpsCallable)) return Promise.reject(Object.assign(new Error('Service de simulation indisponible.'), { code: 'unavailable' }));
    return fns.httpsCallable('simulateAlertRule')({ rule: rule }).then(r => (r && r.data) || {});
  }

  // ── CSO ENERGY ALERTS (meter overconsumption — cso_energy_alerts) ──
  // Exposed globally (not just inside consommations.js) so the dashboard and
  // notification center can show these alerts even if nobody opened the
  // Compteurs & Relevés page this session.
  const R_CSO_ALERTS = () => db.collection('cso_energy_alerts');
  function listenCsoAlerts(cb) {
    return R_CSO_ALERTS().orderBy('ts', 'desc').limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, _fsError('cso_energy_alerts'));
  }

  // ── WEEKLY CHECKS (historical archive per week) ──
  const R_WC = () => db.collection('weekly_checks');

  async function getWeeklyChecks(weekKey) {
    const snap = await R_WC().doc(weekKey).get();
    return snap.exists ? snap.data() : null;
  }

  async function saveWeeklyChecks(weekKey, data) {
    await R_WC().doc(weekKey).set({ ...data, savedAt: FV.serverTimestamp() });
  }

  async function deleteWeeklyChecks(weekKey) {
    await R_WC().doc(weekKey).delete();
  }

  async function updateWeeklyTasks(weekKey, dayId, slot, items) {
    await R_WC().doc(weekKey).update({ [`tasks.${dayId}_${slot}`]: items });
  }

  // Phase D1 : écriture des tâches par lots de 10 au plus (10 opérations ×
  // 2 lectures de règles = 20, limite Firestore d'un lot), avec nouvel essai
  // élément par élément si un lot est refusé. Le nettoyage des coches (semaines
  // ANTÉRIEURES à la semaine active seulement, voir resetChecksBeforeWeek) et
  // la remise à zéro des affectations sont faits EN DERNIER, uniquement si
  // TOUTES les tâches sont écrites : en cas d'échec partiel, rien n'est
  // supprimé et une erreur 'promote-partial' (failedKeys) est levée ; la
  // relance réécrit les mêmes valeurs (set) — sans doublon ni perte de coche.
  const PROMOTE_CHUNK = 10;

  // ── Remise à zéro CIBLÉE de config/checks (Phase D1, correctif rotation) ──
  // Clé de coche (helpers.js:checkKey) :
  //   {propriétaire}_{AAAA_Wnn}_{AAAA-MM-JJ}_{créneau}_{tâche}
  // Le propriétaire (« name:{nom} ») et l'identifiant de tâche peuvent
  // contenir « _ » : la semaine est lue par le motif _AAAA_Wnn_AAAA-MM-JJ_,
  // jamais par découpage. Seules les coches des semaines ANTÉRIEURES à la
  // semaine active sont supprimées ; la semaine active, les semaines futures,
  // les champs techniques (_ck, _ckBy) et toute clé au format non reconnu
  // sont CONSERVÉS. Jamais de set({}) : une reprise de rotation ne peut donc
  // pas effacer une coche faite après un premier échec. Écriture unique
  // (update) : en cas d'erreur, rien n'est supprimé.
  const CHECK_KEY_WEEK_RE = /_(\d{4}_W\d{2})_\d{4}-\d{2}-\d{2}_/;
  function checkKeyWeek(key) {
    const m = CHECK_KEY_WEEK_RE.exec(String(key || ''));
    return m ? m[1] : null;
  }
  async function resetChecksBeforeWeek(activeWeekKey) {
    if (!isValidWeekKey(activeWeekKey)) throw _wtErr('invalid-week-key', 'Semaine active invalide : ' + activeWeekKey);
    const snap = await R.checks().get();
    const data = snap.exists ? (snap.data() || {}) : {};
    const plain = {}, dotted = [];
    const kept = { active: 0, future: 0, unrecognized: 0, meta: 0 };
    Object.keys(data).forEach(k => {
      if (k === '_ck' || k === '_ckBy') { kept.meta++; return; }
      const wk = checkKeyWeek(k);
      if (!wk) { kept.unrecognized++; return; }
      if (wk === activeWeekKey) { kept.active++; return; }
      if (wk > activeWeekKey) { kept.future++; return; }
      if (k.indexOf('.') >= 0) dotted.push(k); else plain[k] = FV.delete();
    });
    const deleted = Object.keys(plain).length + dotted.length;
    if (Object.keys(plain).length) await R.checks().update(plain);
    // Clé contenant « . » (nom de propriétaire) : FieldPath, sinon update()
    // l'interpréterait comme un chemin imbriqué.
    for (const k of dotted) await R.checks().update(new firebase.firestore.FieldPath(k), FV.delete());
    return { deleted, kept };
  }

  async function promoteWeeklyToActive(tasksData, activeWeekKey) {
    // Semaine active obligatoire, vérifiée AVANT toute écriture.
    if (!isValidWeekKey(activeWeekKey)) throw _wtErr('invalid-week-key', 'Semaine active invalide : ' + activeWeekKey);
    const entries = Object.entries(tasksData || {});
    const failedKeys = [];
    for (let i = 0; i < entries.length; i += PROMOTE_CHUNK) {
      const chunk = entries.slice(i, i + PROMOTE_CHUNK);
      const batch = db.batch();
      chunk.forEach(([key, items]) => batch.set(db.collection('tasks').doc(key), { items }));
      try {
        await batch.commit();
      } catch (e) {
        for (const [key, items] of chunk) {
          try { await db.collection('tasks').doc(key).set({ items }); }
          catch (e1) { failedKeys.push(key); }
        }
      }
    }
    if (failedKeys.length) {
      const err = new Error(failedKeys.length + ' liste(s) de tâches non enregistrée(s) : ' + failedKeys.join(', ') + ' — coches et affectations NON remises à zéro.');
      err.code = 'promote-partial';
      err.failedKeys = failedKeys;
      throw err;
    }
    // Coches : suppression CIBLÉE des semaines antérieures à la semaine active
    // (jamais de remise à zéro globale). Affectations : remise à zéro de la
    // nouvelle semaine, comme avant (elles ont été archivées par la rotation).
    const checks = await resetChecksBeforeWeek(activeWeekKey);
    await db.collection('config').doc('assignments').set({});
    return { tasks: entries.length, checks };
  }

  // ── CHAUFFAGE CTA/VC — DJU, circuits, relevés manuels, recommandations ──
  // 4 collections NOUVELLES, introduites avec le module CTA/VC. Aucune
  // d'elles n'a encore de règle dans firestore.rules : tant que ces règles
  // ne sont pas ajoutées (proposition séparée, à valider), toute lecture ou
  // écriture échoue avec permission-denied sur un Firestore réel (refus par
  // défaut) — ces fonctions sont fonctionnelles et testées via le mock de
  // tests/mock-firebase.js, mais pas opérationnelles en production tant que
  // les règles ne sont pas déployées.
  //
  // Permissives à dessein ("if true", écriture incluse, jamais de
  // suppression dure) : les Techniciens/Responsables s'authentifient par
  // code PIN (request.auth == null côté Firestore, voir firestore.rules),
  // donc une règle "Admin Firebase Auth uniquement" comme celle de
  // config/hotel_config leur interdirait toute saisie — même pattern que
  // org_tasks/org_config (refonte Organisation Responsable), pas un nouveau
  // choix d'architecture.
  const R_HEATING_CIRCUITS = () => db.collection('heating_circuits');
  const R_HEATING_READINGS = () => db.collection('heating_readings');
  const R_HEATING_RECOS    = () => db.collection('heating_recommendations');
  const R_WEATHER_DAILY    = () => db.collection('weather_daily');
  // ── CONFIGURATION THERMIQUE (bâtiments/pièces/courbes) ──
  // heating_circuits reste la SEULE collection "installation" (CTA/VC/
  // réseau/autre) — pas de nouvelle collection redondante : ce chantier
  // transforme son champ buildingId d'un énumérable codé en dur
  // ('batiment_1'/'batiment_2') en une VRAIE référence vers
  // heating_buildings/{id}, créé et configuré depuis l'interface.
  const R_HEATING_BUILDINGS = () => db.collection('heating_buildings');
  const R_HEATING_ROOMS = () => db.collection('heating_rooms');
  const R_HEATING_CURVE_POINTS = () => db.collection('heating_curve_points');
  const R_HEATING_AUDIT = () => db.collection('heating_config_audit');

  // onError (2e paramètre, optionnel) : en PLUS du log console existant
  // (_fsError), prévient l'appelant qu'une erreur a coupé l'écoute — un
  // onSnapshot Firestore qui échoue (ex. permission-denied) NE REDÉMARRE
  // JAMAIS seul, même après correction des règles côté serveur, tant que le
  // code n'en relance pas un nouveau explicitement. Voir assets/js/pages/
  // cta-vc.js:_subscribe(), qui utilise ce paramètre pour se reconnecter
  // automatiquement (une fois) plutôt que de rester silencieusement figé.
  function listenHeatingCircuits(cb, onError) {
    return R_HEATING_CIRCUITS().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_circuits')(err); if (onError) onError(err); });
  }
  // actor (2e paramètre, optionnel, rétrocompatible) : trace l'installation
  // dans le journal d'audit (CONFIGURATION THERMIQUE) au même titre que les
  // bâtiments/pièces/courbes — une installation EST de la configuration
  // structurelle. Omis, le circuit est créé/modifié sans entrée d'audit
  // (appelants existants non mis à jour), jamais une erreur.
  async function addHeatingCircuit(data, actor) {
    const ref = R_HEATING_CIRCUITS().doc(uuid());
    await ref.set({ ...data, archived: false, createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp() });
    if (actor) await _logConfigChange('installation', ref.id, _diffForAudit({}, data), actor);
    return ref.id;
  }
  async function updateHeatingCircuit(id, data, actor) {
    const ref = R_HEATING_CIRCUITS().doc(id);
    const existing = actor ? (await ref.get()).data() : null;
    await ref.update({ ...data, updatedAt: FV.serverTimestamp() });
    if (actor) await _logConfigChange('installation', id, _diffForAudit(existing, data), actor);
  }
  async function archiveHeatingCircuit(id, archived, actor) {
    await updateHeatingCircuit(id, { archived: !!archived }, actor);
  }
  // REFONTE CTA/VC Phase 6 — photo d'installation. Même idiome EXACT que
  // uploadBuildingPhoto/deleteBuildingPhotoImage (Phase 5) : même timeout
  // (60s), même mécanisme task.on('state_changed'), même nettoyage
  // best-effort. Chemin heating_circuits/{circuitId}/{uuid}.jpg — déjà
  // couvert par storage.rules.draft-phase5 (testé par émulateur, voir
  // tests/storage_rules_phase5_test.js, section 5).
  async function uploadInstallationPhoto(installationId, file) {
    if (!storage) throw new Error("Firebase Storage non disponible");
    const { uuid } = window.MX;
    const ref = storage.ref(`heating_circuits/${installationId}/${uuid()}.jpg`);
    return await new Promise((resolve, reject) => {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error("Upload timeout")); }
      }, 60000);
      const task = ref.put(file, { contentType: "image/jpeg" });
      task.on('state_changed', null,
        err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
        async () => { if (!done) { done = true; clearTimeout(timer); resolve(await task.snapshot.ref.getDownloadURL()); } }
      );
    });
  }
  async function deleteInstallationPhotoImage(url) {
    if (!storage || !url) return;
    try { await storage.refFromURL(url).delete(); }
    catch (e) { console.warn('[InstallationPhoto] Échec suppression ancienne image Storage (non bloquant) :', e); }
  }

  function listenHeatingReadings(cb, onError) {
    return R_HEATING_READINGS().orderBy('recordedAt', 'desc').limit(500).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_readings')(err); if (onError) onError(err); });
  }
  // Append-only : une "correction" crée un NOUVEAU relevé référençant
  // l'ancien (correctsId) plutôt que d'écraser l'historique (consigne
  // explicite : "une correction ne doit pas détruire silencieusement
  // l'historique").
  async function addHeatingReading(data) {
    const ref = R_HEATING_READINGS().doc(uuid());
    await ref.set({ ...data, createdAt: FV.serverTimestamp() });
    return ref.id;
  }

  function listenHeatingRecommendations(cb, onError) {
    return R_HEATING_RECOS().orderBy('createdAt', 'desc').limit(300).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_recommendations')(err); if (onError) onError(err); });
  }
  async function addHeatingRecommendation(data) {
    const ref = R_HEATING_RECOS().doc(uuid());
    await ref.set({ status: 'a_examiner', ...data, createdAt: FV.serverTimestamp() });
    return ref.id;
  }
  // Statut uniquement : "acceptée" (décision) reste distinct d'"appliquée"
  // (confirmation technicien que le réglage a réellement été changé sur
  // l'installation) — jamais fusionnés dans la même écriture implicite.
  async function setHeatingRecommendationStatus(id, status, actor, extra) {
    await R_HEATING_RECOS().doc(id).update({
      status, decidedAt: FV.serverTimestamp(), decidedBy: actor || '',
      ...(extra || {}),
    });
  }
  // Expiration automatique (temps écoulé, pas une décision humaine) —
  // volontairement SÉPARÉE de setHeatingRecommendationStatus : n'écrit
  // jamais decidedAt/decidedBy (réservés à une vraie décision acceptée/
  // refusée), pour que "expirée" reste visiblement distincte d'"appliquée"
  // ou de toute décision humaine dans l'historique. Durée centralisée dans
  // MX.HeatingEngine.RECO_EXPIRY_DAYS (assets/js/utils/heating-engine.js).
  async function expireHeatingRecommendation(id) {
    await R_HEATING_RECOS().doc(id).update({ status: 'expiree', expiredAt: FV.serverTimestamp() });
  }

  // ── REFONTE CTA/VC — cycle de validation complet à 5 états ──
  // Ajoute un cycle QUANTITATIF, en PLUS du cycle qualitatif v1 ci-dessus
  // (a_examiner/acceptee/refusee/appliquee/expiree, jamais retiré — les
  // enregistrements existants restent valides et affichables tels quels).
  // Une proposition v2 (moteur quantitatif, voir heating-engine.js) suit :
  //   proposition_generee → validee → reglage_effectue → consigne_confirmee
  //                                                      → controle_effectue
  // avec deux branches possibles à tout moment avant 'reglage_effectue' :
  //   refusee (terminal) | reportee (différée, redevient visible comme une
  //   proposition active — jamais un statut terminal).
  // engineVersion:'v2' marque une proposition de ce cycle, pour que l'UI et
  // les filtres d'historique distinguent sans ambiguïté les deux familles de
  // statuts qui partagent la même collection heating_recommendations.
  async function addHeatingProposal(data) {
    const ref = R_HEATING_RECOS().doc(uuid());
    await ref.set({ engineVersion: 'v2', status: 'proposition_generee', ...data, createdAt: FV.serverTimestamp() });
    return ref.id;
  }
  async function validateHeatingProposal(id, actor) {
    await R_HEATING_RECOS().doc(id).update({ status: 'validee', validatedAt: FV.serverTimestamp(), validatedBy: actor || '' });
  }
  async function refuseHeatingProposal(id, actor, reason) {
    await R_HEATING_RECOS().doc(id).update({ status: 'refusee', decidedAt: FV.serverTimestamp(), decidedBy: actor || '', refusalReason: reason || '' });
  }
  // reportedUntil (optionnel) : date AAAA-MM-JJ à partir de laquelle la
  // proposition redevient prioritaire — purement indicatif côté UI, aucune
  // tâche planifiée serveur ne la fait réapparaître automatiquement.
  async function reportHeatingProposal(id, actor, reportedUntil) {
    await R_HEATING_RECOS().doc(id).update({
      status: 'reportee', reportedAt: FV.serverTimestamp(), reportedBy: actor || '',
      reportedUntil: reportedUntil || null,
    });
  }
  // appliedValue : la valeur RÉELLEMENT réglée sur l'installation (saisie
  // technicien) — distincte de la valeur proposée par le moteur
  // (proposal.waterTemp/blowTemp), car un technicien peut légitimement
  // régler une valeur différente (contrainte matérielle, arrondi de
  // l'équipement, etc.) ; les deux restent visibles séparément dans
  // l'historique, jamais l'une écrasée par l'autre.
  async function markHeatingSettingApplied(id, actor, appliedValue) {
    await R_HEATING_RECOS().doc(id).update({
      status: 'reglage_effectue', appliedAt: FV.serverTimestamp(), appliedBy: actor || '',
      appliedValue: appliedValue || null,
    });
  }
  async function confirmHeatingSetpoint(id, actor, confirmedValue) {
    await R_HEATING_RECOS().doc(id).update({
      status: 'consigne_confirmee', confirmedAt: FV.serverTimestamp(), confirmedBy: actor || '',
      confirmedValue: confirmedValue || null,
    });
  }
  // controlReadingId : référence vers le relevé (heating_readings) pris
  // APRÈS le réglage, preuve du contrôle — jamais un nouveau champ de
  // température recopié ici (source unique de vérité = heating_readings).
  async function linkHeatingControlReading(id, actor, controlReadingId) {
    await R_HEATING_RECOS().doc(id).update({
      status: 'controle_effectue', controlledAt: FV.serverTimestamp(), controlledBy: actor || '',
      controlReadingId: controlReadingId || null,
    });
  }

  // ── CONFIGURATION THERMIQUE — journal d'audit ──
  // Une entrée PAR APPEL de modification (pas par champ) : {entityType,
  // entityId, changes:{champ:{old,new}}, actor, at}. Jamais de suppression
  // ni de modification de ce journal (append-only, comme heating_readings)
  // — voir firestore.rules.draft-claims-migration.
  async function _logConfigChange(entityType, entityId, changes, actor) {
    if (!changes || !Object.keys(changes).length) return;
    await R_HEATING_AUDIT().doc(uuid()).set({
      entityType, entityId, changes, actor: actor || '', at: FV.serverTimestamp(),
    });
  }
  // Calcule le diff {champ:{old,new}} entre le document existant et les
  // données soumises — seulement les champs RÉELLEMENT présents dans data
  // (une mise à jour partielle ne doit jamais faire croire que les autres
  // champs ont été remis à une valeur "old -> undefined").
  function _diffForAudit(existing, data) {
    var changes = {};
    Object.keys(data || {}).forEach(function (k) {
      var oldV = existing ? existing[k] : undefined;
      var newV = data[k];
      if (JSON.stringify(oldV) !== JSON.stringify(newV)) changes[k] = { old: (oldV === undefined ? null : oldV), new: (newV === undefined ? null : newV) };
    });
    return changes;
  }

  // ── BÂTIMENTS ── mode: 'automatique' (loi d'eau/régulation auto — MX ne
  // propose JAMAIS de réglage) | 'manuel_assiste' (techniciens réglent,
  // MX propose). Jamais codé en dur ailleurs : toute la logique moteur
  // (heating-engine.js) et les écrans lisent ce champ via l'id réel du
  // bâtiment — voir aussi heating_circuits.buildingId, désormais une
  // référence vers heating_buildings/{id}, plus un énumérable fixe.
  function listenHeatingBuildings(cb, onError) {
    return R_HEATING_BUILDINGS().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_buildings')(err); if (onError) onError(err); });
  }
  async function addHeatingBuilding(data, actor) {
    const ref = R_HEATING_BUILDINGS().doc(uuid());
    await ref.set({ ...data, archived: false, createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), createdBy: actor || '' });
    await _logConfigChange('building', ref.id, _diffForAudit({}, data), actor);
    return ref.id;
  }
  async function updateHeatingBuilding(id, data, actor) {
    const ref = R_HEATING_BUILDINGS().doc(id);
    const existing = (await ref.get()).data();
    await ref.update({ ...data, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
    await _logConfigChange('building', id, _diffForAudit(existing, data), actor);
  }
  async function archiveHeatingBuilding(id, archived, actor) {
    await updateHeatingBuilding(id, { archived: !!archived }, actor);
  }
  // REFONTE CTA/VC Phase 5 — photo de bâtiment. Même idiome EXACT que
  // uploadHeroBanner (db.js:1244) : même timeout (60s), même mécanisme
  // task.on('state_changed'). Chemin heating_buildings/{buildingId}/{uuid}.jpg
  // — scopé par bâtiment, conforme à storage.rules.draft-phase5 (testé par
  // émulateur, voir tests/storage_rules_phase5_test.js).
  async function uploadBuildingPhoto(buildingId, file) {
    if (!storage) throw new Error("Firebase Storage non disponible");
    const { uuid } = window.MX;
    const ref = storage.ref(`heating_buildings/${buildingId}/${uuid()}.jpg`);
    return await new Promise((resolve, reject) => {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error("Upload timeout")); }
      }, 60000);
      const task = ref.put(file, { contentType: "image/jpeg" });
      task.on('state_changed', null,
        err => { if (!done) { done = true; clearTimeout(timer); reject(err); } },
        async () => { if (!done) { done = true; clearTimeout(timer); resolve(await task.snapshot.ref.getDownloadURL()); } }
      );
    });
  }
  // Suppression best-effort — n'échoue jamais bruyamment (même limite déjà
  // acceptée pour hero_banner : un blob orphelin non nettoyé n'est ni une
  // perte de donnée Firestore, ni un risque de sécurité, voir l'audit).
  async function deleteBuildingPhotoImage(url) {
    if (!storage || !url) return;
    try { await storage.refFromURL(url).delete(); }
    catch (e) { console.warn('[BuildingPhoto] Échec suppression ancienne image Storage (non bloquant) :', e); }
  }

  // ── PIÈCES ── alimentent la courbe thermique moyenne du bâtiment (voir
  // MX.HeatingEngine.computeBuildingAverageTemp) — seules les pièces avec
  // trackedActive:true et sélectionnées par le Responsable y participent.
  // L'archivage ne supprime JAMAIS les relevés déjà liés (roomId sur
  // heating_readings, append-only comme le reste).
  function listenHeatingRooms(cb, onError) {
    return R_HEATING_ROOMS().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_rooms')(err); if (onError) onError(err); });
  }
  async function addHeatingRoom(data, actor) {
    const ref = R_HEATING_ROOMS().doc(uuid());
    await ref.set({ ...data, archived: false, createdAt: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(), createdBy: actor || '' });
    await _logConfigChange('room', ref.id, _diffForAudit({}, data), actor);
    return ref.id;
  }
  async function updateHeatingRoom(id, data, actor) {
    const ref = R_HEATING_ROOMS().doc(id);
    const existing = (await ref.get()).data();
    await ref.update({ ...data, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
    await _logConfigChange('room', id, _diffForAudit(existing, data), actor);
  }
  async function archiveHeatingRoom(id, archived, actor) {
    await updateHeatingRoom(id, { archived: !!archived }, actor);
  }
  // Relevé de température AMBIANTE d'une pièce (jamais un relevé
  // d'installation — roomId XOR circuitId sur heating_readings, jamais les
  // deux ni aucun des deux, voir firestore.rules.draft-claims-migration).
  // recordedAt (5e paramètre, optionnel) : Date ou chaîne ISO saisie par le
  // technicien dans le vrai formulaire de relevé de pièce (voir
  // assets/js/pages/heating-config.js:_openRoomReadingForm) — permet de
  // saisir un relevé a posteriori (ex. tournée du matin notée plus tard).
  // Omis, retombe sur l'instant présent (rétrocompatible avec les appels
  // existants). Plusieurs relevés le même jour pour la même pièce sont
  // TOUJOURS acceptés — append-only, aucune limite, aucune fusion.
  async function addRoomReading(roomId, temp, author, comment, recordedAt) {
    const ref = R_HEATING_READINGS().doc(uuid());
    const recordedAtIso = recordedAt ? (recordedAt instanceof Date ? recordedAt.toISOString() : recordedAt) : new Date().toISOString();
    await ref.set({ roomId, temp, author: author || '', comment: comment || '', recordedAt: recordedAtIso, createdAt: FV.serverTimestamp() });
    return ref.id;
  }

  // ── COURBES DJU / TEMPÉRATURE INTÉRIEURE (points programmés) ──
  // Seule collection heating_* où la suppression est autorisée : ce sont
  // des points de RÉFÉRENCE configurés par un humain (jamais une mesure
  // historique), corriger une erreur de saisie ne doit pas laisser un
  // point fantôme indéfiniment. Ne contient JAMAIS de valeur inventée par
  // MX — uniquement ce que le Responsable saisit explicitement.
  function listenHeatingCurvePoints(cb, onError) {
    return R_HEATING_CURVE_POINTS().onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_curve_points')(err); if (onError) onError(err); });
  }
  async function addHeatingCurvePoint(data, actor) {
    const ref = R_HEATING_CURVE_POINTS().doc(uuid());
    await ref.set({ ...data, createdAt: FV.serverTimestamp(), createdBy: actor || '' });
    await _logConfigChange('curve_point', ref.id, _diffForAudit({}, data), actor);
    return ref.id;
  }
  async function updateHeatingCurvePoint(id, data, actor) {
    const ref = R_HEATING_CURVE_POINTS().doc(id);
    const existing = (await ref.get()).data();
    await ref.update({ ...data, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' });
    await _logConfigChange('curve_point', id, _diffForAudit(existing, data), actor);
  }
  async function deleteHeatingCurvePoint(id, actor) {
    await _logConfigChange('curve_point', id, { deleted: { old: false, new: true } }, actor);
    await R_HEATING_CURVE_POINTS().doc(id).delete();
  }
  function listenHeatingAudit(cb, onError) {
    return R_HEATING_AUDIT().orderBy('at', 'desc').limit(200).onSnapshot(snap => {
      cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    }, err => { _fsError('heating_config_audit')(err); if (onError) onError(err); });
  }

  // ── REFONTE CTA/VC — configuration (référence DJU, bornes CTA/VC, seuils) ──
  // Document SÉPARÉ de config/hotel_config (coordonnées météo) : évite de
  // mélanger deux responsabilités dans un même document et un même risque de
  // conflit d'écriture. djuBaseTemp absent → l'appelant retombe sur
  // MX.Dju.BASE_TEMP (19), jamais une valeur inventée ici.
  const R_HEATING_CONFIG = () => db.collection('config').doc('heating_config');
  function listenHeatingConfig(cb, onError) {
    return R_HEATING_CONFIG().onSnapshot(snap => {
      cb(snap.exists ? snap.data() : {});
    }, err => { _fsError('heating_config')(err); if (onError) onError(err); });
  }
  async function saveHeatingConfig(data) {
    await R_HEATING_CONFIG().set({ ...data, updatedAt: FV.serverTimestamp() }, { merge: true });
  }

  // weather_daily/{YYYY-MM-DD} — un document par jour, écrit en merge
  // (idempotent) à chaque chargement de météo multi-jours réussi (voir
  // assets/js/app.js:_ensureDailyDjuPersisted). Jamais de recalcul
  // destructif : un jour déjà écrit avec kind:'observed' n'est jamais repris
  // en 'forecast'. Chaque jour (`d`) inclut `lat`/`lon` — les coordonnées
  // réellement utilisées pour le produire — afin qu'un changement de
  // localisation en cours de vie de l'app ne se retrouve jamais mélangé
  // silencieusement sous les mêmes dates sans indication de provenance.
  async function saveWeatherDailyBatch(days) {
    if (!days || !days.length) return;
    const batch = db.batch();
    days.forEach(d => {
      batch.set(R_WEATHER_DAILY().doc(d.date), { ...d, updatedAt: FV.serverTimestamp() }, { merge: true });
    });
    await batch.commit();
  }
  // Interroge sur le champ `date` (toujours présent, identique à l'id du
  // document) plutôt que FieldPath.documentId() — reste simple à simuler
  // dans tests/mock-firebase.js et évite une dépendance à une fonctionnalité
  // Firestore plus avancée pour un gain marginal.
  function listenWeatherDailyRange(fromDateStr, toDateStr, cb) {
    return R_WEATHER_DAILY()
      .where('date', '>=', fromDateStr)
      .where('date', '<=', toDateStr)
      .onSnapshot(snap => {
        cb(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      }, _fsError('weather_daily'));
  }

  // ══════════════════════════════════════════════════════════════════════
  // RVI TECHNICIENS — PHASE 2 : registre des bénéficiaires, configuration
  // mensuelle, journal. Collections RÉSERVÉES aux responsables et
  // administrateurs (firestore.rules). Validation par MX.Rvi (rvi-engine.js,
  // pur) ; chaque écriture est une TRANSACTION versionnée accompagnée, dans la
  // même transaction, de son entrée de journal rvi_audit (jamais d'écriture
  // sans trace, jamais de trace sans écriture). Aucune suppression.
  // ══════════════════════════════════════════════════════════════════════
  const R_RVI_BEN = () => db.collection('rvi_beneficiaries');
  const R_RVI_CFG = () => db.collection('rvi_config');
  const R_RVI_AUD = () => db.collection('rvi_audit');
  function _rvi() { if (!window.MX.Rvi || !window.MX.Rvi.normalizeConfig) throw _wtErr('rvi-unavailable', 'Module RVI non chargé.'); return window.MX.Rvi; }
  function _rviClean(d) { const o = {}; Object.keys(d || {}).forEach(k => { if (d[k] !== undefined) o[k] = d[k]; }); return o; }
  function _rviPlainPeriods(periods) { return (periods || []).map(p => _rviClean({ from: p.from, fromDate: p.fromDate || null, to: p.to || null, toDate: p.toDate || null, addedBy: p.addedBy || '', addedAt: p.addedAt || '', closedBy: p.to ? (p.closedBy || '') : undefined, closedAt: p.to ? (p.closedAt || '') : undefined, reason: p.to ? (p.reason || '') : undefined })); }
  function _rviAudit(tx, entry, actor) {
    tx.set(R_RVI_AUD().doc(), {
      at: FV.serverTimestamp(), by: actor || '', type: entry.type, target: entry.target,
      month: entry.month || null, summary: String(entry.summary || '').slice(0, 1000),
      changes: (entry.changes || []).slice(0, 50).map(c => String(c).slice(0, 200)),
    });
  }
  // Écriture concurrente (règles : version = version lue + 1) : le SDK web ne
  // rejoue pas la transaction et renvoie « permission-denied ». Si la version a
  // changé entre-temps, l'opération sur le REGISTRE est rejouée (elle s'applique
  // à l'état le plus récent) ; une CONFIGURATION ne l'est jamais (le formulaire
  // affiché n'est plus à jour) : conflit explicite.
  async function _rviVersionOf(ref) { try { const s = await ref.get(); return s.exists ? (s.data().version || 0) : 0; } catch (e) { return null; } }

  function listenRviBeneficiaries(cb, onErr) {
    return R_RVI_BEN().onSnapshot(snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), onErr || _fsError('rvi_beneficiaries'));
  }
  function listenRviConfigs(cb, onErr) {
    return R_RVI_CFG().onSnapshot(snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), onErr || _fsError('rvi_config'));
  }
  function listenRviAudit(limitN, cb, onErr) {
    return R_RVI_AUD().orderBy('at', 'desc').limit(limitN || 50).onSnapshot(snap => cb(snap.docs.map(d => ({ id: d.id, ...d.data() }))), onErr || _fsError('rvi_audit'));
  }
  async function getRviConfig(month) {
    const s = await R_RVI_CFG().doc(month).get();
    return s.exists ? { id: s.id, ...s.data() } : null;
  }
  // PHASE 3 — LECTURE SEULE des données d'un mois pour le tableau de bord RVI :
  // semaines (week_slots) couvrant le mois, interventions (si demandé),
  // décisions de vérification des missions (rvi_verifications/{semaine}/decisions,
  // vides tant que la phase 4 n'existe pas) et décisions sur les interventions
  // (rvi_decisions du mois). AUCUNE écriture.
  // Sécurisation phase C (C1) — couche de CHARGEMENT uniquement (le moteur
  // rvi-engine.js n'est pas modifié) : une intervention créée par un
  // technicien (techReport === true) n'est transmise au moteur qu'une fois
  // VALIDÉE par un responsable (validationStatus === 'validee'). En attente
  // ou refusée : absente des données du RVI. Toute autre intervention
  // (créée par un responsable, ou antérieure à ce marquage) est transmise
  // telle quelle — calcul inchangé.
  function rviEligibleInterventions(list) {
    return (list || []).filter(iv => !(iv && iv.techReport === true && iv.validationStatus !== 'validee'));
  }
  async function getRviMonthSources(month, weekKeys, opts) {
    const o = opts || {};
    // Phase C3 — couche de CHARGEMENT : les coches de week_slot_checks sont
    // superposées (valeur effective) avant transmission au moteur ; une
    // semaine sans entrée est transmise strictement telle quelle.
    const weeks = await Promise.all((weekKeys || []).map(async wk => {
      const [s, c] = await Promise.all([R_WEEK_SLOTS().doc(wk).get(), R_WSC().doc(wk).get()]);
      const raw = s.exists ? (s.data() || {}) : {};
      const eff = (s.exists && c.exists) ? _wsApplyChecks(raw, c.data() || {}, wk, false) : raw;
      return { weekKey: wk, days: s.exists ? (eff.days || {}) : {}, exists: s.exists };
    }));
    const missionDecisions = [];
    await Promise.all((weekKeys || []).map(async wk => {
      const s = await db.collection('rvi_verifications').doc(wk).collection('decisions').get();
      s.docs.forEach(d => missionDecisions.push(Object.assign({ id: d.id }, d.data())));
    }));
    const decSnap = await db.collection('rvi_decisions').where('month', '==', month).get();
    const interventionDecisions = decSnap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    let interventions = null;
    if (o.withInterventions) {
      const is = await db.collection('interventions').get();
      interventions = rviEligibleInterventions(is.docs.map(d => Object.assign({ id: d.id }, d.data())));
    }
    return { month, weeks, missionDecisions, interventionDecisions, interventions };
  }
  // Opération sur le registre (create | addPeriod | closePeriod | rename) —
  // voir MX.Rvi.applyBeneficiaryOp. Renvoie le document enregistré.
  async function saveRviBeneficiary(userId, op, actor) {
    const R = _rvi();
    const ref = R_RVI_BEN().doc(String(userId || ''));
    for (let attempt = 1; ; attempt++) {
      let seenV = null;
      try {
        return await db.runTransaction(async tx => {
          const snap = await tx.get(ref);
          const cur = snap.exists ? snap.data() : null;
          seenV = cur ? (cur.version || 0) : 0;
          const at = new Date().toISOString();
          const next = R.applyBeneficiaryOp(cur, Object.assign({ userId }, op), { by: actor || '', at });
          const body = { userId: next.userId, displayName: next.displayName, knownNames: next.knownNames, periods: _rviPlainPeriods(next.periods), version: seenV + 1, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' };
          if (cur) tx.update(ref, body);
          else tx.set(ref, Object.assign(body, { createdAt: FV.serverTimestamp(), createdBy: actor || '' }));
          const o = op || {};
          const what = o.type === 'create' ? 'Inscription au dispositif à partir de ' + (o.fromDate || o.from)
            : o.type === 'addPeriod' ? 'Nouvelle participation à partir de ' + (o.fromDate || o.from)
            : o.type === 'closePeriod' ? 'Fin de participation ' + (o.toDate || o.to) + ' — motif : ' + o.reason
            : 'Nom : « ' + (cur && cur.displayName) + ' » → « ' + next.displayName + ' »';
          _rviAudit(tx, { type: 'beneficiary-' + o.type, target: next.userId, month: o.from || o.to || null, summary: next.displayName + ' — ' + what }, actor);
          return Object.assign({ id: next.userId }, next, { version: seenV + 1 });
        });
      } catch (e) {
        if (_WT_RACE_CODES.indexOf(e && e.code) !== -1 && seenV !== null && attempt < 5) {
          const v = await _rviVersionOf(ref);
          if (v !== null && v !== seenV) { await new Promise(r => setTimeout(r, 40 + Math.random() * 120 * attempt)); continue; }
        }
        throw e;
      }
    }
  }
  // Enregistrement de la configuration d'UN mois. expectedVersion : version lue
  // à l'affichage (0 = pas encore de configuration). Un mois clôturé est en
  // lecture seule. Renvoie { version, config, unchanged? }.
  async function saveRviConfig(month, cfg, expectedVersion, actor) {
    const R = _rvi();
    const ref = R_RVI_CFG().doc(String(month || ''));
    let seenV = null;
    try {
      return await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data() : null;
        seenV = cur ? (cur.version || 0) : 0;
        if (cur && cur.status === 'closed') throw _wtErr('rvi-closed', 'Ce mois est clôturé : sa configuration est en lecture seule.');
        if (typeof expectedVersion === 'number' && expectedVersion !== seenV) throw _wtErr('version-conflict', 'La configuration de ce mois a été modifiée' + (cur && cur.updatedBy ? ' par ' + cur.updatedBy : '') + ' depuis son affichage. Rien n\'a été enregistré : rechargez puis recommencez.');
        const next = R.normalizeConfig(Object.assign({}, cfg, { month, status: 'open' }));
        const changes = R.configDiff(cur ? R.normalizeConfig(Object.assign({}, cur, { month })) : null, next);
        if (cur && !changes.length) return { version: seenV, config: next, unchanged: true };
        const body = { month: next.month, target: next.target, sources: next.sources, participants: next.participants.map(p => _rviClean(p)), status: 'open', version: seenV + 1, updatedAt: FV.serverTimestamp(), updatedBy: actor || '' };
        if (cfg && cfg.prefilledFrom) body.prefilledFrom = String(cfg.prefilledFrom);
        if (cur) tx.update(ref, body);
        else tx.set(ref, Object.assign(body, { createdAt: FV.serverTimestamp(), createdBy: actor || '' }));
        _rviAudit(tx, { type: cur ? 'config-update' : 'config-create', target: month, month, summary: (cur ? 'Configuration modifiée' : 'Configuration créée') + ' — ' + month, changes }, actor);
        return { version: seenV + 1, config: next };
      });
    } catch (e) {
      if (_WT_RACE_CODES.indexOf(e && e.code) !== -1 && seenV !== null) {
        const v = await _rviVersionOf(ref);
        if (v !== null && v !== seenV) throw _wtErr('version-conflict', 'Un autre responsable a enregistré cette configuration au même moment. Rien n\'a été enregistré : rechargez puis recommencez.');
      }
      throw e;
    }
  }

  // ── EXPORT ──
  window.MX = window.MX || {};
  window.MX.DB = {
    frHolidayOf,
    isWeekTemplateV2, buildWeekTemplateV2, blankWeekTemplateV2From, activateWeekTemplateExclusive, applyWeekTemplateMissionOp, updateWeekTemplateMission,
    weekTemplateOverlaps, weekTemplateColumnUsage, weekTemplateMaxColumns: () => WT_LIMITS.columns,
    listenRviBeneficiaries, listenRviConfigs, listenRviAudit, getRviConfig, saveRviBeneficiary, saveRviConfig, getRviMonthSources, rviEligibleInterventions,
    initDefaults, unsubAll,
    listenWeek, listenTeams, listenAlerts, listenAssignments,
    listenChecks, listenTasks, listenAllTasks, listenProducts, listenMessages,
    listenUsers, listenLogs, listenTransfers, listenMissions,
    listenNotes, listenHistory,
    setCheck, setAssignment, setTasks,
    saveAlerts, resetChecks, newWeek, resetChecksBeforeWeek, checkKeyWeek,
    addProduct, updateProduct, deleteProduct,
    uploadMessageImage, sendMessage, deleteMessage,
    listenPlanning, uploadPlanningImage, savePlanning, clearPlanning,
    addUser, correctUserName, updateUser, updateUserPin, changeOwnPin, setUserRole, endPinSession, updateUserPlanningOrder, deleteUser, getUserSnapshot,
    addLog, clearLogs,
    createTransfer, updateTransfer, cancelTransfer,
    addMission, updateMission, deleteMission,
    listenRespTasks, addRespTask, updateRespTask, deleteRespTask,
    listenAnnouncements, sendAnnouncement, deleteAnnouncement,
    togglePin, toggleReaction, markReadAnnouncement,
    listenReplies, sendReply, deleteReply,
    setNote, archiveWeek,
    saveFcmToken, deleteFcmToken,
    updatePresence, listenPresence,
    listenOrders, addOrder, newOrderId, updateOrderStatus, deleteOrder,
    startOrderReceipt, finishOrderReceipt, receiveOrder, closeOrderWithoutStock,
    listenStockChecks, createStockCheck, saveStockCheckDraft, cancelStockCheck,
    commitStockCheck, resumeStockCheck, getStockCheckItems, applyStockMovement, listenStockMovements, getStockMovements, createProductWithStock,
    listenStockFamilies, listenStockZones, createStockRef, updateStockRef, moveProductsTax, checkTaxConflicts, ensureUndefZone, applyStockTaxonomyPlan,
    listenPlanningShifts, loadPlanningMonth, listenPlanningEntries, setPlanningEntry, deletePlanningEntry, savePlanningShifts,
    listenShiftTemplates, addShiftTemplate, updateShiftTemplate, deleteShiftTemplate, duplicateShiftTemplate, initShiftTemplateDefaults,
    listenWeekSlots, getWeekSlots, ensureWeekSlots, loadTemplateIntoWeekDay,
    setWeekSlotAssignee, setWeekSlotTaskDone, deleteWeekSlotInstance, copyWeekSlots,
    wsSyncBadge, wsApplyChecks: (w, c, wk) => _wsApplyChecks(w, c, wk, false),
    moveWeekSlotTask, restoreWeekSlotTask, resetWeekSlotDayMoves,
    listenWeekTemplates, addWeekTemplate, updateWeekTemplate, setWeekTemplateActive, archiveWeekTemplate, duplicateWeekTemplate,
    buildWeekTemplateColumns, emptyWeekTemplateDays, normalizeWeekTemplate, diffWeekTemplateColumns, refreshWeekTemplateColumn, addWeekTemplateColumn,
    previewWeekTemplateApplication, collectWeekActivity, applyWeekTemplateToWeek, isValidWeekKey,
    listenAbsences, addAbsence, validateAbsence, deleteAbsence,
    listenBibleArticles, addBibleArticle, updateBibleArticle, deleteBibleArticle,
    incrementBibleViews, toggleBibleLike,
    listenBibleComments, addBibleComment, deleteBibleComment,
    listenBibleCategories, addBibleCategory, updateBibleCategory, deleteBibleCategory,
    countBibleCategoryArticles, moveBibleCategoryArticles,
    listenAdminJournal, addAdminJournal, clearAdminJournal,
    listenDailyClaims, setDailyClaim, clearDailyClaim,
    purgeOldHistory,
    getBiblePermissions, setBiblePermissions,
    getAdminSessionVersion, forceAdminLogout,
    getHotelConfig, saveHotelConfig, uploadHeroBanner, deleteHeroBannerImage,
    getVersions, saveVersions,
    listenMaintenance, saveMaintenance, logDeploy, listenDeployLog,
    listenNavVisibility, saveNavVisibility,
    listenInterventionsDisplay, saveInterventionsDisplay,
    getRecentBibleArticles,
    listenBadges, listenUserBadges,
    addBadge, updateBadge, deleteBadge,
    assignBadge, removeUserBadge, getUserBadges,
    initDefaultBadges,
    listenNotifications, createNotification,
    markNotificationRead, markAllNotificationsRead,
    deleteNotification, archiveNotification, notifReaderKey, notifStateFor,
    listenRoles, addRole, updateRole, deleteRole,
    listenAlertRules, addAlertRule, updateAlertRule, deleteAlertRule,
    listenTriggeredAlerts, createTriggeredAlert, resolveTriggeredAlert, acknowledgeAlert, clearTodayAlerts,
    listenCsoAlerts,
    listenAlertRulesV2, saveAlertRuleV2, setAlertRuleV2Active, deleteAlertRuleV2, listenAlertRulesAudit,
    listenSupervisionAlerts, setSupervisionAlertStatus, listenAlertsV2Config, setAlertsV2Enabled, simulateAlertRule, getAlertRuleSources,
    getWeeklyChecks, saveWeeklyChecks, deleteWeeklyChecks, updateWeeklyTasks, promoteWeeklyToActive,
    listenHeatingCircuits, addHeatingCircuit, updateHeatingCircuit, archiveHeatingCircuit,
    uploadInstallationPhoto, deleteInstallationPhotoImage,
    listenHeatingReadings, addHeatingReading,
    listenHeatingRecommendations, addHeatingRecommendation, setHeatingRecommendationStatus, expireHeatingRecommendation,
    addHeatingProposal, validateHeatingProposal, refuseHeatingProposal, reportHeatingProposal,
    markHeatingSettingApplied, confirmHeatingSetpoint, linkHeatingControlReading,
    listenHeatingConfig, saveHeatingConfig,
    saveWeatherDailyBatch, listenWeatherDailyRange,
    // CONFIGURATION THERMIQUE (bâtiments/pièces/courbes/audit)
    listenHeatingBuildings, addHeatingBuilding, updateHeatingBuilding, archiveHeatingBuilding,
    uploadBuildingPhoto, deleteBuildingPhotoImage,
    listenHeatingRooms, addHeatingRoom, updateHeatingRoom, archiveHeatingRoom, addRoomReading,
    listenHeatingCurvePoints, addHeatingCurvePoint, updateHeatingCurvePoint, deleteHeatingCurvePoint,
    listenHeatingAudit,
  };
})();
