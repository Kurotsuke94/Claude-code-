(function () {
  let _onLogin  = null;
  let _onLogout = null;
  let _pendingUserId = null;
  // true pendant la fenêtre où confirmPin() clôture une session admin
  // résiduelle avant d'établir la session technicien : empêche le teardown
  // de onAuthStateChanged(null) ci-dessous d'effacer le currentUser qui
  // vient tout juste d'être choisi (race entre auth.signOut() et le
  // déclenchement asynchrone du listener).
  let _switchingToPin = false;
  // true entre l'appel à auth.signInWithEmailAndPassword() dans login() et
  // la fin de cette même tentative (succès ou échec) — voir le commentaire
  // détaillé au point d'utilisation dans onAuthStateChanged() plus bas.
  let _explicitAdminLoginInFlight = false;
  // Correctif B1 : vrai si un compte e-mail SANS claim mxAdmin a été vu
  // (déconnecté aussitôt) — diagnostic / tests uniquement.
  let _unauthorizedAccountSeen = false;

  // ── SUPER-ADMIN ──
  // UN seul compte, en dur — même valeur que isSuperAdmin() dans
  // firestore.rules, qui est la vraie source de vérité côté serveur. Ceci ne
  // sert qu'à l'affichage/aux garde-fous côté client (UX) ; la sécurité
  // réelle est toujours appliquée par les règles Firestore correspondantes
  // (config/adminSession, config/navigation_visibility, …), jamais par cette
  // seule vérification client. Utilisé pour gater les fonctionnalités
  // explicitement réservées au Super Admin (révocation forcée des sessions
  // admin, Visibilité des modules, …) — ne remplace jamais isAdmin() ailleurs
  // pour les fonctionnalités ouvertes à tout admin/responsable.
  var SUPER_ADMIN_EMAIL = 'keyzeur94460@hotmail.fr';
  function isSuperAdmin() {
    var u = window.MX.state.adminUser;
    return !!(u && u.email === SUPER_ADMIN_EMAIL);
  }

  // ── VERSION DE SESSION ADMIN (révocation forcée à distance) ──
  // null tant qu'aucune session admin n'a mémorisé de version de référence.
  var _adminSessionVersion = null;
  var ADMIN_SESSION_CHECK_MS = 3 * 60 * 1000; // 3 min — dans la fourchette 1-5 min demandée

  async function _checkAdminSessionVersion() {
    if (!window.MX.state.adminUser) return; // jamais pour une session technicien PIN
    if (!(window.MX.DB && window.MX.DB.getAdminSessionVersion)) return;
    try {
      var remote = await window.MX.DB.getAdminSessionVersion();
      if (_adminSessionVersion !== null && remote !== _adminSessionVersion) {
        await auth.signOut(); // déclenche le teardown normal via onAuthStateChanged(null) ci-dessous
        _adminSessionVersion = null;
        if (window.MX.showModal) {
          window.MX.showModal(
            'Session administrateur invalidée',
            "Votre session administrateur a été invalidée. Veuillez vous reconnecter.",
            [{ label: 'Se reconnecter', cls: 'confirm', fn: function () { showLogin(); } }]
          );
        }
      }
    } catch (e) { console.warn('[Auth] Vérification version session admin échouée :', e); }
  }
  setInterval(function () { _checkAdminSessionVersion(); _checkAdminSessionExpiry(); _checkPinSessionRole(); }, ADMIN_SESSION_CHECK_MS);

  // ── RÉVOCATION DE RÔLE POUR UNE SESSION PIN (custom token) ──
  // Les claims d'un custom token (role, userId — voir functions/index.js:
  // verifyPin) sont figés au moment de l'émission : contrairement aux
  // custom claims posés par setCustomUserClaims(), ils NE sont PAS
  // réévalués automatiquement par le SDK au fil des rafraîchissements de
  // jeton. Si un admin/responsable change le rôle (ou désactive/supprime)
  // l'utilisateur pendant qu'une session PIN reste ouverte ailleurs (poste
  // partagé, onglet resté ouvert), cette session garderait sinon l'ancien
  // rôle jusqu'à la fermeture du navigateur. Cette vérification périodique
  // compare le rôle réellement enregistré dans Firestore au rôle du jeton
  // et force une nouvelle saisie du PIN en cas de divergence — même
  // mécanisme que _checkAdminSessionVersion ci-dessus, décliné pour les
  // sessions PIN.
  // Déconnexion en cours (« Changer d'utilisateur ») : confirmPin l'attend
  // avant d'ouvrir la session suivante (voir clearCurrentUser).
  let _pendingSignOut = null;
  let _pinSessionClaims = null; // { role, userId, authMs } de la session custom token active, ou null
  // LOT A — durée maximale d'une session PIN (décision D5), aussi contrôlée
  // par les fonctions serveur et firestore.rules (auth_time).
  const PIN_SESSION_MAX_MS = 30 * 24 * 3600 * 1000;
  // Identifiant d'appareil (aléatoire, local) transmis à verifyPin : permet de
  // révoquer la session de CET appareil seulement (endSession) sans
  // déconnecter les autres appareils du même utilisateur.
  function _deviceId() {
    try {
      let id = localStorage.getItem('mx_device_id');
      if (!id || !/^[A-Za-z0-9_-]{8,24}$/.test(id)) {
        const a = new Uint8Array(12); crypto.getRandomValues(a);
        id = Array.from(a).map(function (b) { return 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[b % 62]; }).join('');
        localStorage.setItem('mx_device_id', id);
      }
      return id;
    } catch (e) { return undefined; }
  }

  let _deviceToForget = false; // désinscription à faire dès la prochaine session
  // La session de cet appareil se ferme : il ne doit plus recevoir les
  // notifications push de la personne. À attendre (2,5 s au plus) avant signOut :
  // une écriture en attente est perdue quand la session change.
  function _forgetDevice() {
    const token = window._fcmToken;
    if (!token || !(window.MX.DB && window.MX.DB.deleteFcmToken)) return Promise.resolve();
    window._fcmToken = null;
    const p = window.MX.DB.deleteFcmToken(token).catch(function (e) { console.warn('[FCM] Erreur suppression token :', e); });
    return Promise.race([p, new Promise(function (r) { setTimeout(r, 2500); })]);
  }
  // Session révoquée par le serveur (PIN changé ou réinitialisé) : une lecture
  // réservée aux sessions valides est refusée, deux fois de suite. Une coupure du
  // réseau n'est pas un refus.
  async function _pinSessionRevoked() {
    for (let i = 0; i < 2; i++) {
      if (i) await new Promise(function (r) { setTimeout(r, 1000); });
      try { await db.collection('cso_perf_config').doc('_session').get({ source: 'server' }); return false; }
      catch (e) { if (!e || e.code !== 'permission-denied') return false; }
    }
    return true;
  }

  async function _checkPinSessionRole() {
    if (!_pinSessionClaims) return; // pas de session PIN custom-token active
    const claims = _pinSessionClaims;
    const cu = window.MX.state.currentUser;
    if (!cu) { _pinSessionClaims = null; return; } // session déjà close côté UI
    if (!(window.MX.DB && window.MX.DB.getUserSnapshot)) return;
    try {
      const fresh = await window.MX.DB.getUserSnapshot(_pinSessionClaims.userId);
      const freshRole = fresh ? ((fresh.rank === 'responsable' || fresh.role === 'responsable') ? 'responsable' : 'technicien') : null;
      const expired = !!(_pinSessionClaims.authMs && Date.now() - _pinSessionClaims.authMs > PIN_SESSION_MAX_MS);
      if (expired || freshRole === null || freshRole !== _pinSessionClaims.role || await _pinSessionRevoked()) {
        if (_pinSessionClaims !== claims) return; // autre session ouverte entre-temps
        console.warn('[Auth] Rôle ou PIN modifié, ou utilisateur supprimé — session invalidée, nouvelle saisie du PIN requise.');
        _pinSessionClaims = null;
        await _forgetDevice();
        try { await auth.signOut(); } catch (e) {}
        window.MX.state.currentUser = null;
        localStorage.removeItem('mx_user');
        _destroyUI();
        if (window.MX.showModal) {
          window.MX.showModal(
            'Session invalidée',
            "Vos droits d'accès ont changé. Merci de ressaisir votre code PIN.",
            [{ label: 'Se reconnecter', cls: 'confirm', fn: function () { showUserPicker(); } }]
          );
        } else {
          showUserPicker();
        }
        updateSidebarFooter();
      }
    } catch (e) { console.warn('[Auth] Vérification rôle session PIN échouée :', e); }
  }

  // Retour au premier plan (onglet/PWA ravivé après mise en arrière-plan) :
  // ne pas dépendre uniquement du tick de 3 min, qui peut être fortement
  // retardé/suspendu par le navigateur mobile pendant que l'app est en
  // arrière-plan. visibilityState==='visible' couvre aussi bien un onglet
  // classique qu'une PWA en mode standalone ravivée.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') { _checkAdminSessionVersion(); _checkAdminSessionExpiry(); _checkPinSessionRole(); }
  });

  // pageshow (restauration bfcache iOS/Android) — auth.js n'avait jusqu'ici
  // aucun écouteur pageshow propre (seul MX.UpdateManager, app.js, en avait
  // un pour le code JS/assets — non touché ici). Nécessaire car une reprise
  // depuis le bfcache ne déclenche pas toujours visibilitychange de façon
  // fiable, en particulier sur iOS Safari/PWA.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) { _checkAdminSessionExpiry(); _checkPinSessionRole(); }
  });

  // Déclenché uniquement par le super-admin (bouton "Forcer la déconnexion
  // des admins", admin.js). Incrémente la version côté Firestore PUIS adopte
  // immédiatement cette nouvelle version en local : contrairement à un
  // simple appel à MX.DB.forceAdminLogout(), le poste qui déclenche l'action
  // ne se retrouve jamais lui-même avec une version locale périmée — seules
  // les AUTRES sessions admin (dont la version locale reste l'ancienne)
  // seront déconnectées à leur prochaine vérification.
  async function forceAdminLogout() {
    var newVersion = await window.MX.DB.forceAdminLogout();
    _adminSessionVersion = newVersion;
    return newVersion;
  }

  // ── EXPIRATION DE SESSION ADMIN APPLICATIVE (indépendante de Firebase) ──
  // Persistence.SESSION (firebase-config.js) borne la session Firebase au
  // contexte de navigation — mais sur Android/PWA, ce contexte peut être
  // suspendu puis restauré par l'OS/Chrome sans être réellement détruit,
  // faisant survivre une session Admin authentique bien plus longtemps que
  // prévu (voir diagnostic session_01VNPpkGhGKg8oaFrpLH4ZAU). Cette
  // enveloppe locale ajoute une SECONDE barrière, purement temporelle et
  // indépendante de Firebase : une fenêtre FIXE de ADMIN_SESSION_MAX_MS
  // ancrée sur le dernier login() EXPLICITE réussi — jamais prolongée par
  // l'activité, un clic, une navigation, visibilitychange, pageshow ou un
  // contrôle périodique.
  //
  // RÈGLE DE SÉCURITÉ ABSOLUE : cette enveloppe ne sert JAMAIS à ACCORDER
  // les droits admin — isAdmin() ne dépend que de MX.state.adminUser, lui-
  // même dérivé uniquement de Firebase Auth (onAuthStateChanged). Elle sert
  // UNIQUEMENT à REFUSER une session Firebase par ailleurs valide mais
  // devenue trop ancienne. Une enveloppe absente pour l'UID admin courant
  // est toujours traitée comme expirée (fail-closed), jamais comme "non
  // concerné".
  var ADMIN_SESSION_ENVELOPE_KEY = 'mx_admin_session';
  var ADMIN_SESSION_MAX_MS = 2 * 60 * 60 * 1000; // 2h fixes depuis login()

  function _readAdminSessionEnvelope() {
    try {
      var raw = localStorage.getItem(ADMIN_SESSION_ENVELOPE_KEY);
      if (!raw) return null;
      var env = JSON.parse(raw);
      if (!env || typeof env.uid !== 'string' || typeof env.expiresAt !== 'number') return null;
      return env;
    } catch (e) { return null; }
  }

  // Appelée UNIQUEMENT depuis login(), après un succès explicite de
  // signInWithEmailAndPassword — JAMAIS depuis onAuthStateChanged, pour ne
  // jamais confondre une restauration de session persistée (reload, retour
  // de background, restauration Android) avec une authentification réelle.
  function _writeAdminSessionEnvelope(uid, email) {
    try {
      var now = Date.now();
      localStorage.setItem(ADMIN_SESSION_ENVELOPE_KEY, JSON.stringify({
        uid: uid,
        email: email || '',
        startedAt: now,
        expiresAt: now + ADMIN_SESSION_MAX_MS
      }));
    } catch (e) { console.warn('[Auth] Erreur écriture enveloppe session admin :', e); }
  }

  function _clearAdminSessionEnvelope() {
    try { localStorage.removeItem(ADMIN_SESSION_ENVELOPE_KEY); } catch (e) {}
  }

  function _isAdminSessionEnvelopeValid(uid) {
    var env = _readAdminSessionEnvelope();
    return !!(env && env.uid === uid && Date.now() < env.expiresAt);
  }

  // Vérification périodique / retour au premier plan : une session déjà
  // exposée (adminUser actif) dont l'enveloppe vient d'expirer doit être
  // coupée même sans nouvel évènement Firebase (le SDK ne prévient jamais
  // spontanément du simple écoulement du temps). Réutilise le teardown
  // normal déclenché par onAuthStateChanged(null) via auth.signOut().
  function _checkAdminSessionExpiry() {
    var admin = window.MX.state.adminUser;
    if (!admin) return;
    if (_isAdminSessionEnvelopeValid(admin.uid)) return;
    console.warn('[Auth] Session admin applicative expirée (>2h depuis le login) — déconnexion.');
    _clearAdminSessionEnvelope();
    auth.signOut().catch(function (e) { console.warn('[Auth] Erreur signOut (session admin expirée) :', e); });
    if (window.MX.showModal) {
      window.MX.showModal(
        'Session administrateur expirée',
        "Votre session administrateur a expiré (durée maximale : 2 heures). Veuillez vous reconnecter.",
        [{ label: 'Se reconnecter', cls: 'confirm', fn: function () { showLogin(); } }]
      );
    }
  }

  auth.onAuthStateChanged(async user => {
    const prevAdmin = !!window.MX.state.adminUser;

    // ── MIGRATION CUSTOM CLAIMS ──
    // Depuis que confirmPin() authentifie les comptes PIN via un custom
    // token (voir plus bas, et functions/index.js:verifyPin), une session
    // Responsable/Technicien a ELLE AUSSI isAnonymous === false — exactement
    // comme un vrai Admin Firebase (email/mot de passe). Ce seul champ ne
    // suffit donc plus à distinguer les deux cas, contrairement à avant la
    // migration. Seul request.auth.token.firebase.sign_in_provider (un
    // claim du jeton, jamais modifiable côté client) permet de trancher de
    // façon fiable — exactement le même critère que isAdmin() dans
    // firestore.rules côté serveur. 'custom' == session PIN (verifyPin),
    // 'anonymous' == session de bootstrap, tout le reste (typiquement
    // 'password') == candidat Administrateur, retenu UNIQUEMENT avec le claim
    // mxAdmin (correctif B1, voir plus bas).
    // Fail-closed : si la lecture du jeton échoue pour une raison
    // quelconque, ne JAMAIS accorder les droits admin par défaut.
    let candidateAdmin = null;
    let _freshPinClaims = null; // capturé ici si la session courante est une session PIN (custom token)
    if (user && user.isAnonymous === false) {
      let signInProvider = null;
      let claims = null;
      let authMs = 0;
      try {
        const tokenResult = await user.getIdTokenResult();
        claims = (tokenResult && tokenResult.claims) || null;
        signInProvider = (claims && claims.firebase) ? claims.firebase.sign_in_provider : null;
        authMs = (tokenResult && Date.parse(tokenResult.authTime)) || 0;
      } catch (e) {
        console.warn('[Auth] Lecture du jeton (sign_in_provider) échouée :', e);
      }
      // CORRECTIF B1 : Administrateur = session e-mail/mot de passe ET claim
      // mxAdmin === true (posé uniquement par scripts/set-admin-claim.js).
      // Même politique que firestore.rules (isAdmin) et functions/pin-auth.js.
      if (signInProvider === 'password' && claims && claims.mxAdmin === true) {
        candidateAdmin = user;
      } else if (signInProvider && signInProvider !== 'custom') {
        // Compte e-mail ORDINAIRE (même vérifié) : aucun droit, déconnecté.
        // La sécurité réelle est côté serveur (règles + fonctions) ; ceci
        // évite seulement d'afficher une interface inutilisable.
        console.warn('[Auth] Compte non autorisé (aucun droit Administrateur) — déconnexion.');
        _unauthorizedAccountSeen = true;
        auth.signOut().catch(function () {});
        return;
      } else if (signInProvider === 'custom' && claims && claims.userId && claims.role) {
        // LOT A — session PIN limitée à 30 jours (également imposée par le
        // serveur et les règles) : au-delà, nouvelle saisie du PIN.
        if (authMs && Date.now() - authMs > PIN_SESSION_MAX_MS) {
          console.warn('[Auth] Session PIN de plus de 30 jours — nouvelle saisie du PIN requise.');
          _forgetDevice().then(function () { return auth.signOut(); }).catch(function () {});
        } else {
          _freshPinClaims = { userId: claims.userId, role: claims.role, authMs: authMs };
        }
      }
    }
    // Référence pour _checkPinSessionRole() ci-dessus (null si ce n'est pas
    // une session PIN custom-token active).
    _pinSessionClaims = _freshPinClaims;

    // Enveloppe absente ou expirée pour cet UID : cette session Firebase,
    // même valide côté SDK, n'est PAS autorisée à s'exposer côté app.
    // Vérifié AVANT toute assignation d'état/UI — aucun rendu admin, aucune
    // navigation admin, aucun _onLogin() ne doit jamais se produire ici.
    //
    // EXCEPTION — _explicitAdminLoginInFlight : le SDK Firebase Auth déclenche
    // ce onAuthStateChanged AVANT que la promesse de
    // auth.signInWithEmailAndPassword() dans login() ne se résolve (vérifié
    // empiriquement contre l'émulateur Auth réel — l'écart est de quelques
    // millisecondes mais systématique, pas une rare condition de course).
    // _writeAdminSessionEnvelope() n'a donc jamais eu la moindre chance de
    // s'exécuter avant ce contrôle lors d'un login FRAIS : sans cette
    // exception, CETTE vérification rejetait inconditionnellement chaque
    // connexion admin, y compris la plus légitime qui soit (login() vient
    // littéralement de réussir). L'exception ne s'applique qu'à la fenêtre
    // stricte ouverte par login() lui-même — une session réellement
    // restaurée (reload, retour de background) ne passe jamais par ce
    // drapeau et reste pleinement soumise au contrôle d'enveloppe.
    if (candidateAdmin && _explicitAdminLoginInFlight) {
      // Rien à faire ici : on laisse tomber jusqu'à l'assignation normale
      // ci-dessous. login() écrira l'enveloppe juste après (comportement
      // inchangé), la rendant valide pour les prochains contrôles
      // périodiques (_checkAdminSessionExpiry, retour au premier plan).
    } else if (candidateAdmin && !_isAdminSessionEnvelopeValid(candidateAdmin.uid)) {
      console.warn('[Auth] Session admin Firebase restaurée mais enveloppe locale absente/expirée — refus et déconnexion.');
      window.MX.state.adminUser = null;
      _clearAdminSessionEnvelope();
      auth.signOut().catch(function (e) { console.warn('[Auth] Erreur signOut (session admin expirée) :', e); });
      updateSidebarFooter();
      return;
    }

    window.MX.state.adminUser = candidateAdmin;

    // ── RÉCONCILIATION SESSION PIN AU DÉMARRAGE/RESTAURATION ──
    // MX.state.currentUser (localStorage "mx_user") peut survivre à une
    // fermeture complète du navigateur (stockage LOCAL, jamais effacé),
    // alors que la session Firebase (Persistence.SESSION, voir
    // firebase-config.js) ne survit PAS — custom token inclus : au
    // redémarrage, seule une session anonyme fraîche est recréée. Un
    // "currentUser" local qui ne correspond à AUCUNE session custom-token
    // active n'a alors plus aucune preuve serveur de son rôle — jamais le
    // traiter comme une session valide (même règle que pour une session
    // admin restaurée sans enveloppe valide, ci-dessus) : on l'efface et on
    // exige une nouvelle saisie du PIN. Ignoré pendant _switchingToPin
    // (changement de profil volontaire, déjà géré par clearCurrentUser) et
    // pendant la brève fenêtre où confirmPin() vient tout juste de signer
    // (candidateAdmin ou _freshPinClaims non nuls dans ce cas).
    if (!candidateAdmin && !_freshPinClaims && !_switchingToPin && window.MX.state.currentUser) {
      console.warn('[Auth] Session PIN locale sans jeton serveur valide (redémarrage du navigateur ?) — nouvelle saisie du PIN requise.');
      _deviceToForget = true;
      window.MX.state.currentUser = null;
      localStorage.removeItem('mx_user');
    }
    // Session fermée par le SDK : sans utilisateur (user null), l'écriture serait
    // perdue au changement d'identité. Faite dès la session suivante (anonyme).
    if (_deviceToForget && user) { _deviceToForget = false; _forgetDevice(); }
    // Profil local (localStorage « mx_user », modifiable dans le navigateur)
    // différent de l'identité PROUVÉE par le jeton serveur : le jeton fait
    // foi. On n'affiche jamais un autre profil que celui vérifié.
    if (_freshPinClaims && window.MX.state.currentUser && window.MX.state.currentUser.id !== _freshPinClaims.userId) {
      // Cas anormal (profil local modifié à la main) : profil effacé, nouvelle
      // saisie du PIN demandée. Les droits serveur restent ceux du jeton.
      console.warn('[Auth] Profil local différent de l\'identité vérifiée par le serveur — nouvelle saisie du PIN requise.');
      window.MX.state.currentUser = null;
      localStorage.removeItem('mx_user');
    }

    // ── DEBUG AUTH (temporaire) ──
    var _cu  = window.MX.state.currentUser;
    var _roles = window.MX.state.roles || [];
    var _roleDef = _cu && _cu.roleId ? _roles.find(function(r){ return r.id === _cu.roleId; }) : null;
    console.group('%c[Maintix] 🔐 Auth State Changed', 'color:#60A5FA;font-weight:700');
    console.log('Utilisateur connecté :', user ? 'Oui (Firebase Admin)' : 'Non');
    console.log('Email :', user ? user.email : '—');
    console.log('UID :', user ? user.uid : '—');
    console.log('adminUser :', !!window.MX.state.adminUser);
    console.log('currentUser (PIN) :', _cu ? _cu.name : '—');
    console.log('Role détecté :', user ? 'Administrateur Firebase' : (_cu ? (_roleDef ? _roleDef.name : _cu.role) : 'Non connecté'));
    console.log('isAdmin() :', isAdmin());
    console.log('canSeeAll() :', canSeeAll());
    console.groupEnd();

    if (user) {
      _onLogin && _onLogin(user);
      // « admin » : l'Administrateur seulement. Une session PIN rouverte (rechargement)
      // garde l'appareil au nom de la personne ; une session anonyme n'inscrit rien.
      if (candidateAdmin) _registerFcmToken("admin");
      else if (_freshPinClaims && window.MX.state.currentUser) _registerFcmToken(window.MX.state.currentUser.name);
      MX.DB && MX.DB.updatePresence && MX.DB.updatePresence(user.email ? user.email.split("@")[0] : "admin");
      // Mémorise la version de session admin courante comme référence pour
      // ce poste : toute divergence future (forceAdminLogout ailleurs)
      // déclenchera _checkAdminSessionVersion() ci-dessus.
      if (MX.DB && MX.DB.getAdminSessionVersion) {
        MX.DB.getAdminSessionVersion().then(function (v) { _adminSessionVersion = v; }).catch(function () {});
      }
      // Rebuild nav with admin sections now that auth is confirmed
      if (window.MX && window.MX.buildNav) {
        try { window.MX.buildNav(); } catch(e) {}
      }
    } else {
      _adminSessionVersion = null; // toujours réinitialisé dès qu'il n'y a plus d'admin (même si !prevAdmin)
      _clearAdminSessionEnvelope(); // idem pour l'enveloppe de session admin (tout signOut réel, quelle qu'en soit la cause)
      if (prevAdmin && !_switchingToPin) {
        // Admin logout → full session teardown: clear PIN user + destroy UI
        _pendingUserId = null;
        window.MX.state.currentUser = null;
        localStorage.removeItem('mx_user');
        _destroyUI();
        // Reset admin login form (email/password/error)
        const lf = document.getElementById('login-form');
        if (lf) lf.reset();
        const le = document.getElementById('login-error');
        if (le) le.classList.add('hidden');
      }
      _onLogout && _onLogout();
    }
    updateSidebarFooter();
  });

  function onLogin(cb)  { _onLogin  = cb; }
  function onLogout(cb) { _onLogout = cb; }
  function isAdmin()    { return !!window.MX.state.adminUser; }
  function canSeeAll()  { return isAdmin() || (window.MX.state.currentUser && window.MX.state.currentUser.role === "responsable"); }

  // ── FCM TOKEN REGISTRATION ──
  async function _registerFcmToken(userName) {
    const m = window.MX.messaging;
    const v = window.MX.VAPID_KEY;
    if (!m || !v || v.startsWith('REMPLACER')) {
      console.log('[FCM] Messaging non disponible — token non enregistré');
      return;
    }
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      console.log('[FCM] Permission notifications non accordée — token non enregistré');
      return;
    }
    try {
      const platform = /iphone|ipad|ipod/i.test(navigator.userAgent) ? 'ios'
        : /android/i.test(navigator.userAgent) ? 'android' : 'desktop';
      const reg   = await navigator.serviceWorker.getRegistration('/sw.js');
      const token = await m.getToken({ vapidKey: v, serviceWorkerRegistration: reg });
      // Session fermée ou changée pendant l'attente du jeton : ne pas réinscrire.
      const cu = window.MX.state.currentUser;
      if (!(userName === "admin" && window.MX.state.adminUser) && !(cu && cu.name === userName)) return;
      if (token) {
        await MX.DB.saveFcmToken(token, userName, platform);
        window._fcmToken = token;
        console.log('[FCM] ✅ Token enregistré (' + platform + ') :', token.slice(0, 20) + '…');
        m.onTokenRefresh(async function() {
          try {
            const newToken = await m.getToken({ vapidKey: v, serviceWorkerRegistration: reg });
            if (newToken && newToken !== window._fcmToken) {
              await MX.DB.saveFcmToken(newToken, userName, platform);
              window._fcmToken = newToken;
              console.log('[FCM] 🔄 Token rafraîchi :', newToken.slice(0, 20) + '…');
            }
          } catch(refreshErr) {
            console.error('[FCM] Erreur refresh token :', refreshErr);
          }
        });
      } else {
        console.warn('[FCM] getToken() a renvoyé null — vérifier APNs (iOS) ou permissions');
      }
    } catch(e) { console.error('[FCM] ❌ Erreur enregistrement token :', e.code || '', e.message || e); }
  }

  // ── USER IDENTITY (PIN) ──
  function isResponsable() {
    const cu = window.MX.state.currentUser;
    return !!cu && (cu.rank === 'responsable' || cu.role === 'responsable');
  }

  // Permission check — works for role-system users (roleId) and legacy users
  function can(module, action) {
    if (isAdmin()) return true;
    const cu = window.MX.state.currentUser;
    if (!cu) return false;
    if (cu.roleId) {
      const role = (window.MX.state.roles || []).find(r => r.id === cu.roleId);
      if (role && role.permissions) return !!(role.permissions[module] && role.permissions[module][action]);
      return false;
    }
    // Legacy fallback: no roleId assigned → use old role field
    if (cu.role === 'responsable') return true;
    const TECH = { checklist: ['view','check'], planning: ['view'], counters: ['view','enter'], interventions: ['view'], messages: ['view','send'], resources: ['view'], 'cta-vc': ['view','record'], 'heating-config': ['view','record'] };
    return !!(TECH[module] && TECH[module].includes(action));
  }

  function setCurrentUser(user) {
    window.MX.state.currentUser = user ? {
      id:     user.id,
      name:   user.name,
      role:   user.role   || "technicien",
      rank:   user.rank   || (user.role === 'responsable' ? 'responsable' : 'utilisateur'),
      roleId: user.roleId || null,
      color:  user.color  || null,
    } : null;
    if (user) localStorage.setItem("mx_user", JSON.stringify(window.MX.state.currentUser));
    else      localStorage.removeItem("mx_user");
    localStorage.removeItem("mx_worker"); // clean up old key

    // ── DEBUG PIN USER (temporaire) ──
    var _cu = window.MX.state.currentUser;
    var _roles = window.MX.state.roles || [];
    var _roleDef = _cu && _cu.roleId ? _roles.find(function(r){ return r.id === _cu.roleId; }) : null;
    console.group('%c[Maintix] 👤 Utilisateur PIN Changed', 'color:#4ADE80;font-weight:700');
    console.log('Utilisateur connecté :', _cu ? _cu.name : 'Déconnecté');
    console.log('Role :', _cu ? (_roleDef ? _roleDef.name : _cu.role) : '—');
    console.log('RoleId :', _cu ? (_cu.roleId || 'aucun') : '—');
    console.log('isAdmin() :', isAdmin());
    console.log('canSeeAll() :', canSeeAll());
    console.log('Permissions :', _roleDef ? JSON.stringify(_roleDef.permissions || {}) : (_cu && _cu.role === 'responsable' ? 'tout (responsable)' : 'standard technicien'));
    console.log('Menus affichés :', canSeeAll() ? 'TOUS (admin/responsable)' : 'Filtrés par rôle');
    console.groupEnd();

    updateSidebarFooter();
    MX.buildNav && MX.buildNav();
    const page = MX.state.currentPage;
    if (page && MX.DAYS && MX.DAYS.find(d => d.id === page)) MX.Pages.Checklist.render(page);
    if (user) {
      _registerFcmToken(user.name);
      MX.DB && MX.DB.updatePresence && MX.DB.updatePresence(user.name);
      setTimeout(() => MX.showNotifOnboarding && MX.showNotifOnboarding(), 1500);
    }
  }

  function clearCurrentUser() {
    _forgetDevice();
    _destroyUI();         // close modals, destroy page listeners — before state is wiped
    setCurrentUser(null); // clear MX.state.currentUser + localStorage
    // Filet de sécurité : si une session Firebase non anonyme est encore
    // active — Admin (poste partagé) OU session PIN par custom token
    // (voir confirmPin) — la terminer aussi. "Changer d'utilisateur" ne
    // doit JAMAIS laisser un jeton/rôle résiduel du profil précédent actif
    // pendant que le prochain profil n'a pas encore ressaisi son PIN
    // (firebase-config.js rétablit automatiquement la session anonyme de
    // base dès que ce signOut se termine).
    if (auth.currentUser && auth.currentUser.isAnonymous === false) {
      // LOT A — session PIN : révocation CÔTÉ SERVEUR de cet appareil
      // (endSession) avant la déconnexion locale ; jamais bloquant (2,5 s max).
      const wasPin = !!_pinSessionClaims;
      const endingUid = auth.currentUser.uid;
      _pinSessionClaims = null;
      const ending = (wasPin && MX.DB && MX.DB.endPinSession)
        ? Promise.race([MX.DB.endPinSession().catch(function () {}), new Promise(function (r) { setTimeout(r, 2500); })])
        : Promise.resolve();
      // Ne déconnecte QUE la session qu'on termine : jamais celle de la
      // personne suivante si elle s'est déjà connectée entre-temps.
      const p = ending.then(function () {
        if (auth.currentUser && auth.currentUser.uid === endingUid) return auth.signOut();
      }).catch(function(e) { console.warn('[Auth] Erreur signOut résiduel :', e); });
      _pendingSignOut = p;
      p.then(function () { if (_pendingSignOut === p) _pendingSignOut = null; });
    }
    showUserPicker();
  }

  function promptLogin() {
    if (isAdmin()) return;
    const users = MX.state.users || [];
    if (!users.length) return; // no profiles yet, let admin set up first
    const cu = MX.state.currentUser;
    if (cu && users.find(u => u.id === cu.id)) return; // already logged in
    showUserPicker();
  }

  function showUserPicker() {
    const users = MX.state.users || [];
    const list  = document.getElementById("user-picker-list");
    if (!list) return;

    if (!users.length) {
      list.innerHTML = `<div style="text-align:center;padding:20px;color:var(--text2);font-size:13px">
        Aucun profil configuré.<br>Un administrateur doit créer les profils dans le panneau Admin.
      </div>`;
    } else {
      list.innerHTML = users.map(u => {
        const nc  = MX.userColors ? MX.userColors(u.name) : { bg: MX.avatarBg(u.name), fg: MX.avatarFg(u.name) };
        const bg  = u.color || nc.bg;
        const fg  = u.color ? MX._contrastColor(u.color) : nc.fg;
        const lbl = u.role === "responsable" ? "Responsable" : "Technicien";
        return `<button onclick="MX.Auth.selectUser('${u.id}')" style="display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--bg3);border:1px solid var(--border2);border-radius:12px;cursor:pointer;width:100%;text-align:left;transition:var(--t)" onmouseover="this.style.borderColor='var(--cyan)'" onmouseout="this.style.borderColor='var(--border2)'">
          <span style="width:42px;height:42px;border-radius:12px;background:${bg};color:${fg};display:inline-flex;align-items:center;justify-content:center;font-size:15px;font-weight:700;font-family:var(--ffm);flex-shrink:0">${MX.esc(u.name.substring(0,2).toUpperCase())}</span>
          <div style="flex:1">
            <div style="font-size:14px;font-weight:600">${MX.esc(u.name)}</div>
            <div style="font-size:11px;color:var(--text2)">${lbl}</div>
          </div>
          <i class="fas fa-chevron-right" style="color:var(--text3);font-size:12px"></i>
        </button>`;
      }).join('');
    }

    document.getElementById("user-picker").classList.remove("hidden");
  }

  function hidePicker() {
    document.getElementById("user-picker").classList.add("hidden");
  }

  function selectUser(userId) {
    const user = (MX.state.users || []).find(u => u.id === userId);
    if (!user) return;
    hidePicker();
    _pendingUserId = userId;

    // Wipe the shared modal completely — any previously open task form must not bleed through
    MX.closeModal && MX.closeModal();
    ['m-body', 'm-title', 'm-sub', 'm-actions'].forEach(function(id) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    });

    // Show PIN entry in modal
    const nc  = MX.userColors ? MX.userColors(user.name) : { bg: MX.avatarBg(user.name), fg: MX.avatarFg(user.name) };
    const bg  = user.color || nc.bg;
    const fg  = user.color ? _contrastColor(user.color) : nc.fg;

    document.getElementById("m-title").textContent = "";
    document.getElementById("m-sub").innerHTML = `
      <div style="display:flex;flex-direction:column;align-items:center;gap:10px;padding:8px 0 4px">
        <div style="width:56px;height:56px;border-radius:16px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;font-family:var(--ffm)">${MX.esc(user.name.substring(0,2).toUpperCase())}</div>
        <div style="font-size:16px;font-weight:700">${MX.esc(user.name)}</div>
        <div style="font-size:12px;color:var(--text2)">Entrez votre code PIN</div>
      </div>`;

    const ac = document.getElementById("m-actions");
    ac.innerHTML = `
      <input id="pin-input" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="10" class="fi"
        placeholder="••••" autocomplete="one-time-code"
        style="text-align:center;letter-spacing:8px;font-size:22px;font-family:var(--ffm);margin-bottom:4px">
      <div id="pin-error" style="font-size:12px;color:var(--red);text-align:center;min-height:18px;margin-bottom:6px"></div>
      <button class="modal-btn confirm" onclick="MX.Auth.confirmPin()"><i class="fas fa-check"></i> Confirmer</button>
      <button class="modal-btn cancel" onclick="MX.Auth.backToPicker()"><i class="fas fa-arrow-left"></i> Retour</button>`;

    document.getElementById("modal-bg").classList.add("show");

    setTimeout(() => {
      const inp = document.getElementById("pin-input");
      if (inp) {
        inp.focus();
        inp.addEventListener("keydown", e => { if (e.key === "Enter") MX.Auth.confirmPin(); });
      }
    }, 80);
  }

  // ── VÉRIFICATION PIN — MIGRATION CUSTOM TOKEN ──
  // Avant cette migration, confirmPin() comparait le PIN saisi au hash
  // stocké DIRECTEMENT dans le navigateur (MX.hashPin) : une session
  // obtenue ainsi n'était jamais vérifiable côté serveur (request.auth
  // restait celui de la connexion anonyme pour tout utilisateur PIN —
  // firestore.rules ne pouvait donc PAS distinguer un Responsable d'un
  // Technicien, voir le rapport d'audit). Dorénavant, la vérification PIN
  // est intégralement déléguée au callable serveur verifyPin
  // (functions/index.js, Admin SDK) : lui seul lit le PIN stocké, lui seul
  // décide du rôle, lui seul émet un custom token portant ce rôle comme
  // claim — jamais modifiable depuis ce fichier. RÈGLE DE SÉCURITÉ
  // ABSOLUE : ne jamais considérer un rôle fourni ou recalculé côté client
  // comme une preuve d'autorisation ; ce fichier ne fait plus QUE relayer
  // le PIN saisi au serveur et appliquer le jeton qu'il renvoie.
  async function confirmPin() {
    const user = (MX.state.users || []).find(u => u.id === _pendingUserId);
    if (!user) return;
    const entered = (document.getElementById("pin-input") || {}).value || "";
    const errEl   = document.getElementById("pin-error");
    const btn     = document.querySelector("#m-actions .modal-btn.confirm");

    if (!/^[0-9]{4,8}$/.test(entered)) {
      if (errEl) errEl.textContent = "PIN incorrect. Réessayez.";
      const inp = document.getElementById("pin-input");
      if (inp) { inp.value = ""; inp.focus(); }
      return;
    }

    if (errEl) errEl.textContent = "";
    if (btn) btn.disabled = true;

    try {
      // Fin de la session précédente d'abord (« Changer d'utilisateur »).
      if (_pendingSignOut) { try { await _pendingSignOut; } catch (e) {} }
      if (!(window.MX.Functions && window.MX.Functions.httpsCallable)) {
        throw Object.assign(new Error("Service d'authentification indisponible."), { code: 'unavailable' });
      }
      const verifyPin = window.MX.Functions.httpsCallable('verifyPin');
      const result = await verifyPin({ userId: user.id, pin: entered, deviceId: _deviceId() });
      const token  = result && result.data && result.data.token;
      if (!token) throw Object.assign(new Error('Réponse serveur invalide.'), { code: 'internal' });

      // Un technicien qui se connecte par PIN ne doit jamais hériter d'une
      // session Firebase Admin résiduelle (poste partagé) : on la termine
      // d'abord, et on attend la fin du signOut avant d'établir la session
      // PIN pour éviter que le teardown de onAuthStateChanged(null) (ci-
      // dessus) n'efface le currentUser qu'on vient de définir.
      if (window.MX.state.adminUser) {
        _switchingToPin = true;
        try { await auth.signOut(); } catch (e) {}
        _switchingToPin = false;
      }
      // Établit la session Firebase réelle portant le rôle vérifié serveur
      // (claim `role`) — condition désormais nécessaire pour que
      // firestore.rules puisse un jour distinguer Responsable/Technicien
      // (voir firestore.rules.draft-claims-migration, non déployé).
      // Session PIN conservée sur l'appareil (LOCAL) : l'utilisateur reste
      // connecté après fermeture de l'application, comme aujourd'hui.
      try { await auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL); } catch (pe) { console.warn('[Auth] setPersistence(LOCAL) a échoué :', pe); }
      await auth.signInWithCustomToken(token);

      MX.closeModal();
      _pendingUserId = null;
      setCurrentUser(user);
      MX.toast("Bienvenue " + user.name + " !");
    } catch (ex) {
      console.warn('[Auth] confirmPin échoué :', (ex && ex.code) || (ex && ex.message) || ex);
      const code = (ex && ex.code) || '';
      let msg;
      if (code === 'functions/resource-exhausted' || code === 'resource-exhausted') {
        // Message de verrouillage anti-brute-force — jamais une fuite de
        // données (ne révèle ni l'existence du compte ni le PIN), juste un
        // délai à respecter : sans risque à afficher tel quel.
        msg = (ex && ex.message) || "Trop de tentatives — réessayez plus tard.";
      } else if (code === 'functions/unavailable' || code === 'unavailable'
              || code === 'functions/deadline-exceeded' || code === 'functions/internal'
              || code === 'functions/failed-precondition' || code === 'failed-precondition') {
        msg = "Connexion impossible. Vérifiez votre réseau et réessayez.";
      } else if (code === 'functions/unauthenticated' || code === 'unauthenticated') {
        // App Check (Lot A.1) : l'application n'a pas pu être vérifiée — jamais
        // renvoyé pour un mauvais PIN, ne révèle donc rien sur le compte.
        msg = "Vérification de l'application impossible. Rechargez la page et réessayez.";
      } else {
        // invalid-argument, permission-denied (mauvais PIN), ou tout autre
        // cas : jamais de détail distinctif — ne jamais laisser deviner si
        // le compte existe ou pourquoi exactement l'appel a échoué.
        msg = "PIN incorrect. Réessayez.";
      }
      if (errEl) errEl.textContent = msg;
      const inp = document.getElementById("pin-input");
      if (inp) { inp.value = ""; inp.focus(); }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function backToPicker() {
    _pendingUserId = null;
    MX.closeModal();
    showUserPicker();
  }

  function skipPicker() {
    hidePicker();
    setCurrentUser(null);
  }

  function _contrastColor(hex) {
    if (!hex || hex.length < 7) return "#FFFFFF";
    const r = parseInt(hex.slice(1,3),16), g = parseInt(hex.slice(3,5),16), b = parseInt(hex.slice(5,7),16);
    return (r*299 + g*587 + b*114) / 1000 > 128 ? "#0C0C0E" : "#FFFFFF";
  }
  // Expose for helpers.js
  window.MX._contrastColor = _contrastColor;

  // ── SESSION TEARDOWN ──
  function _destroyUI() {
    // 1. Close any open modal and wipe all modal content slots
    MX.closeModal && MX.closeModal();
    ['m-body', 'm-title', 'm-sub', 'm-actions'].forEach(function(id) {
      const el = document.getElementById(id);
      if (el) el.innerHTML = '';
    });
    // 2. Hide user picker overlay
    hidePicker();
    // 3. Destroy page-level Firestore listeners
    const P = window.MX && window.MX.Pages;
    try { P && P.OrgResp     && P.OrgResp._destroy     && P.OrgResp._destroy();     } catch(e) {}
    try { P && P.MesMissions && P.MesMissions._destroy && P.MesMissions._destroy(); } catch(e) {}
    try { P && P.Bible       && P.Bible._destroy       && P.Bible._destroy();       } catch(e) {}
    try { P && P.Planning    && P.Planning._destroy    && P.Planning._destroy();    } catch(e) {}
    try { P && P.Equipe      && P.Equipe._destroy      && P.Equipe._destroy();      } catch(e) {}
    try { P && P.MxDoc       && P.MxDoc._destroy       && P.MxDoc._destroy();       } catch(e) {}
    try { P && P.AlertConfig && P.AlertConfig.stop && P.AlertConfig.stop(); } catch(e) {}
    // 4. Stop alerts engine
    try { window.MX.AlertsEngine && window.MX.AlertsEngine.stop && window.MX.AlertsEngine.stop(); } catch(e) {}
  }

  // ── FIREBASE ADMIN AUTH ──
  async function login(e) {
    e.preventDefault();
    const email = document.getElementById("login-email").value.trim();
    const pass  = document.getElementById("login-password").value;
    const btn   = document.getElementById("login-btn");
    const err   = document.getElementById("login-error");

    btn.disabled = true;
    btn.textContent = "Connexion…";
    err.classList.add("hidden");

    try {
      // Ouvre la fenêtre d'exception lue par onAuthStateChanged() — voir le
      // commentaire détaillé là-bas. Doit être positionné AVANT l'appel,
      // car onAuthStateChanged peut se déclencher avant même que ce await
      // ne rende la main ici (vérifié empiriquement contre l'émulateur).
      _explicitAdminLoginInFlight = true;
      // Session Administrateur limitée à l'onglet (postes partagés) — voir
      // firebase-config.js. Posée avant la connexion, comme l'exige le SDK.
      try { await auth.setPersistence(firebase.auth.Auth.Persistence.SESSION); } catch (pe) { console.warn('[Auth] setPersistence(SESSION) a échoué :', pe); }
      const cred = await auth.signInWithEmailAndPassword(email, pass);
      // CORRECTIF B1 : mot de passe correct ne suffit pas — le compte doit
      // porter le claim mxAdmin (Administrateur explicitement autorisé).
      let adminClaim = false;
      try {
        const tr = await cred.user.getIdTokenResult();
        const c = (tr && tr.claims) || {};
        adminClaim = !!(c.mxAdmin === true && c.firebase && c.firebase.sign_in_provider === 'password');
      } catch (ce) { adminClaim = false; }
      if (!adminClaim) {
        try { await auth.signOut(); } catch (so) {}
        const ue = new Error('unauthorized-admin'); ue.code = 'mx/unauthorized-admin';
        throw ue;
      }
      // Ancre la fenêtre de validité de la session admin applicative (2h
      // fixes, voir plus haut) sur CETTE authentification explicite —
      // jamais recréée ailleurs (onAuthStateChanged ne fait que la lire),
      // pour ne jamais confondre un vrai login avec une simple restauration
      // de session persistée.
      _writeAdminSessionEnvelope(cred.user.uid, cred.user.email);
      hideLogin();
      MX.toast("Connecté en tant qu'administrateur ✓");
      MX.showPage("admin");
    } catch (ex) {
      err.textContent = (ex && ex.code === 'mx/unauthorized-admin')
        ? "Compte non autorisé : ce compte n'a pas les droits Administrateur."
        : "Email ou mot de passe incorrect.";
      err.classList.remove("hidden");
    } finally {
      _explicitAdminLoginInFlight = false;
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Se connecter';
    }
  }

  function logout() {
    MX.showModal("Déconnexion", "Quitter le mode administrateur ?", [
      { label: "Se déconnecter", cls: "danger", fn: () => auth.signOut() },
      { label: "Annuler",       cls: "cancel" }
    ]);
  }

  function requireAdmin(cb) {
    if (isAdmin()) { cb(); return; }
    showLogin(cb);
  }

  let _afterLogin = null;
  function showLogin(afterLoginCb) {
    _afterLogin = afterLoginCb || null;
    document.getElementById("login-overlay").classList.remove("hidden");
    setTimeout(() => document.getElementById("login-email").focus(), 100);
  }
  function hideLogin() {
    document.getElementById("login-overlay").classList.add("hidden");
    if (_afterLogin) { _afterLogin(); _afterLogin = null; }
  }
  function cancelLogin() { hideLogin(); }

  function updateSidebarFooter() {
    const el = document.getElementById("sidebar-footer");
    if (!el) return;
    const admin = window.MX.state.adminUser;
    const cu    = window.MX.state.currentUser;

    if (admin) {
      const email    = admin.email || "";
      const initials = email.substring(0, 2).toUpperCase();
      el.innerHTML = `
        <button class="sxf-btn" onclick="MX.Auth.logout()">
          <div class="sxf-avatar sxf-avatar--admin">${MX.esc(initials)}</div>
          <div class="sxf-info">
            <div class="sxf-name">${MX.esc(email.split("@")[0])}</div>
            <div class="sxf-role"><span class="sxf-dot sxf-dot--on"></span><span class="sxf-role-lbl">Administrateur</span></div>
          </div>
          <i class="fas fa-sign-out-alt sxf-logout"></i>
        </button>`;
    } else if (cu) {
      const nc       = MX.userColors ? MX.userColors(cu.name) : { bg: MX.avatarBg(cu.name), fg: MX.avatarFg(cu.name) };
      const bg       = cu.color || nc.bg;
      const fg       = cu.color ? _contrastColor(cu.color) : nc.fg;
      const _cuRole  = (window.MX.state.roles || []).find(r => r.id === cu.roleId);
      const lbl      = _cuRole ? (_cuRole.emoji ? _cuRole.emoji + ' ' + _cuRole.name : _cuRole.name) : (cu.role === "responsable" ? "Responsable" : "Technicien");
      const fullUser = (MX.state.users || []).find(u => u.id === cu.id) || cu;
      const gradeBadge = (MX.Rewards && MX.Rewards.getUserGradeBadge) ? MX.Rewards.getUserGradeBadge(cu.name, { small: true }) : "";
      const rUser    = (MX.state.rewardsUsers || {})[cu.name] || {};
      const pts      = rUser.points || 0;
      const _sfBdgBorder = MX.badgeBorder ? MX.badgeBorder(cu.name) : null;
      el.innerHTML = `
        <button class="sxf-btn" onclick="MX.Auth.clearCurrentUser()">
          <div class="sxf-avatar" style="background:${bg};color:${fg}${_sfBdgBorder?';border:2px solid '+_sfBdgBorder:''}">${
            fullUser.avatarUrl
              ? `<img src="${MX.esc(fullUser.avatarUrl)}" class="sxf-avatar-img">`
              : MX.esc(cu.name.substring(0, 2).toUpperCase())
          }</div>
          <div class="sxf-info">
            <div class="sxf-name">${MX.badgeTag ? MX.badgeTag(cu.name) : ''}${MX.esc(cu.name)}</div>
            <div class="sxf-role">
              <span class="sxf-dot sxf-dot--on"></span>
              <span class="sxf-role-lbl">${lbl}</span>
              ${pts ? `<span class="sxf-pts">${pts} pts</span>` : ""}
            </div>
            ${gradeBadge ? `<div class="sxf-grade">${gradeBadge}</div>` : ""}
          </div>
          <i class="fas fa-exchange-alt sxf-logout"></i>
        </button>`;
    } else {
      el.innerHTML = `
        <div class="sxf-anon">
          <button class="sxf-anon-btn sxf-anon-btn--primary" onclick="MX.Auth.showUserPicker()"><i class="fas fa-user-circle"></i> Se connecter</button>
          <button class="sxf-anon-btn" onclick="MX.showPage('utilisateurs')"><i class="fas fa-shield-halved"></i> Administration</button>
        </div>`;
    }
    if ("Notification" in window && Notification.permission !== "granted") {
      const d = document.createElement("div");
      d.style.cssText = "padding:4px 0 0";
      d.innerHTML = `<button onclick="MX.enableNotifications()" style="display:flex;align-items:center;gap:6px;padding:7px 12px;border:1px solid var(--border2);border-radius:8px;background:var(--bg4);color:var(--text2);cursor:pointer;font-size:11px;font-family:var(--ffs);width:100%;justify-content:center"><i class="fas fa-bell-slash"></i> Activer les notifications</button>`;
      el.appendChild(d);
    }
    if (MX._canInstall) {
      const d = document.createElement("div");
      d.style.cssText = "padding:4px 0 0";
      d.innerHTML = `<button onclick="MX.tryInstall()" style="display:flex;align-items:center;gap:6px;padding:7px 12px;border:1px solid var(--cyan-border);border-radius:8px;background:var(--cyan-dim);color:var(--cyan);cursor:pointer;font-size:11px;font-family:var(--ffs);width:100%;justify-content:center"><i class="fas fa-download"></i> Installer l'appli</button>`;
      el.appendChild(d);
    }
  }

  window.MX = window.MX || {};
  window.MX.Auth = {
    login, logout, requireAdmin, showLogin, hideLogin, cancelLogin,
    isAdmin, canSeeAll, isResponsable, isSuperAdmin, can, onLogin, onLogout,
    _unauthorizedAccountSeen: function () { return _unauthorizedAccountSeen; }, // correctif B1 (tests)
    setCurrentUser, clearCurrentUser, promptLogin,
    showUserPicker, hidePicker, selectUser, confirmPin, backToPicker, skipPicker,
    updateSidebarFooter,
    // Déclenchement manuel de la vérification de version de session admin
    // (normalement automatique toutes les 3 min) — utile pour un contrôle
    // immédiat après "Forcer la déconnexion des admins", et pour les tests.
    // Ne révoque jamais une session valide ; aucune élévation de droits.
    checkAdminSessionVersionNow: _checkAdminSessionVersion,
    forceAdminLogout,
    // Déclenchement manuel de la vérification d'expiration de la session
    // admin applicative (normalement automatique : périodique, visibility-
    // change, pageshow) — utile pour un contrôle immédiat et pour les tests.
    checkAdminSessionExpiryNow: _checkAdminSessionExpiry,
    // Déclenchement manuel de la revérification du rôle d'une session PIN
    // (normalement automatique : périodique, visibility-change, pageshow) —
    // utile pour un contrôle immédiat et pour les tests.
    checkPinSessionRoleNow: _checkPinSessionRole,
  };
})();
