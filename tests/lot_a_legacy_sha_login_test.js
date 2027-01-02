// Audit de compatibilité Lot A — les 7 comptes de production ont un ancien PIN
// SHA-256 dans users/{id}.pin et AUCUNE fiche users_private (comptage en
// lecture seule du 2026-11-07). Ce test reproduit EXACTEMENT cette situation
// avec 7 comptes FICTIFS (2 responsables, 5 techniciens, PIN synthétiques) et
// exerce les VRAIES fonctions (functions/pin-auth.js), les VRAIS scripts
// (migrate-pins-v2.js, purge-public-pins.js) et les VRAIES règles
// (firestore.rules) sur les ÉMULATEURS Firestore + Auth. Aucune production.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pin \
//     "node tests/lot_a_legacy_sha_login_test.js"
//
// App Check : non imposé (APP_CHECK_ENFORCE absent = défaut de production).
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const RULES = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
let failures = 0;
const out = console.log.bind(console);
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else out('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const PEPPER = 'test-pepper-maintix-audit-legacy-0123456789abcdef';

// 7 comptes fictifs (mêmes formats qu'en production : SHA-256 dans users.pin).
const ACCOUNTS = [
  { id: 'resp-kevin-fictif', name: 'Kevin (fictif)', role: 'responsable', pin: '4821' },
  { id: 'resp-alban-fictif', name: 'Alban (fictif)', role: 'responsable', pin: '7390' },
  { id: 'tech-1-fictif', name: 'Tech 1', role: 'technicien', pin: '1593' },
  { id: 'tech-2-fictif', name: 'Tech 2', role: 'technicien', pin: '2604' },
  { id: 'tech-3-fictif', name: 'Tech 3', role: 'technicien', pin: '3715' },
  { id: 'tech-4-fictif', name: 'Tech 4', role: 'technicien', pin: '4826' },
  { id: 'tech-5-fictif', name: 'Tech 5', role: 'technicien', pin: '5937' },
];
const WRONG = '0000';

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = 'demo-maintix-pin';
  process.env.PIN_PEPPER = PEPPER;
  delete process.env.APP_CHECK_ENFORCE;

  // ── Capture de TOUS les journaux (fonctions + scripts) pour l'audit de fuite ──
  const LOGS = [];
  const cap = (k) => (...a) => { LOGS.push(k + ' ' + a.map(x => (typeof x === 'string' ? x : (x && x.stack) || JSON.stringify(x))).join(' ')); };
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = cap('log'); console.warn = cap('warn'); console.info = cap('info');
  const origErr = console.error;
  console.error = (...a) => { if (/^FAIL /.test(String(a[0]))) origErr(...a); else cap('error')(...a); };

  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const { DocumentReference } = require(path.join(FUNCTIONS_DIR, 'node_modules', '@google-cloud', 'firestore'));
  const db = admin.firestore();
  const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const { runMigrationV2 } = require(path.join(__dirname, '..', 'scripts', 'migrate-pins-v2.js'));
  const { runPurge } = require(path.join(__dirname, '..', 'scripts', 'purge-public-pins.js'));
  const MAINTIX_APP = { appId: '1:98524288307:web:681d2df0c7ac216caf9a46' };
  const ANON = { uid: 'anon-tablette', token: { firebase: { sign_in_provider: 'anonymous' } } };
  const call = async (fn, data, auth) => {
    try { return { ok: true, r: await fns[fn].run({ data, auth: auth || ANON, app: MAINTIX_APP }) }; }
    catch (e) { return { ok: false, code: e.code, msg: e.message }; }
  };
  const login = (a, pin, deviceId) => call('verifyPin', { userId: a.id, pin, deviceId: deviceId || ('tab' + a.id.replace(/[^a-z0-9]/gi, '').slice(0, 12)) });
  const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  const priv = async (id) => { const s = await db.collection('users_private').doc(id).get(); return s.exists ? (s.data() || {}) : null; };
  const pub = async (id) => ((await db.collection('users').doc(id).get()).data() || {}).pin;
  const attempts = async (id) => { const s = await db.collection('pin_attempts').doc(id).get(); return s.exists ? s.data() : null; };
  const quiet = () => ({ log: () => {} });

  async function seed() {
    for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller', 'logs']) {
      const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete()));
    }
    for (const a of ACCOUNTS) {
      await db.collection('users').doc(a.id).set({ name: a.name, role: a.role, rank: a.role === 'responsable' ? 'responsable' : 'utilisateur', pin: sha(a.pin) });
    }
  }
  // Panne simulée UNE fois sur une écriture users_private choisie (interruption),
  // directe ou dans une transaction.
  function failOnce(pred) {
    const origSet = DocumentReference.prototype.set;
    let fired = false;
    DocumentReference.prototype.set = function (data, opts) {
      if (!fired && this.path.indexOf('users_private/') === 0 && pred(data)) { fired = true; return Promise.reject(new Error('panne simulée (réseau)')); }
      return origSet.call(this, data, opts);
    };
    const T = admin.firestore.Transaction.prototype, origTx = T.set;
    T.set = function (ref, data, opts) {
      if (!fired && ref.path.indexOf('users_private/') === 0 && pred(data)) { fired = true; throw new Error('panne simulée (réseau)'); }
      return origTx.call(this, ref, data, opts);
    };
    return () => { DocumentReference.prototype.set = origSet; T.set = origTx; return fired; };
  }

  await seed();
  const [K, A, T1, T2, T3, T4, T5] = ACCOUNTS;

  out('\n--- 0. Situation de départ = production (7 SHA-256 dans users, users_private vide) ---');
  ok('0.1 7 comptes, 7 empreintes SHA-256 publiques, aucune fiche privée', (await db.collection('users').get()).size === 7 && (await Promise.all(ACCOUNTS.map(a => pub(a.id)))).every(v => C.SHA256_HEX_RE.test(v)) && (await db.collection('users_private').get()).size === 0);

  out('\n--- 1. verifyPin reconnaît l\'ancien PIN SHA-256 ; PIN incorrect : aucune migration ---');
  for (const a of ACCOUNTS) {
    const r = await login(a, WRONG);
    ok('1.1 ' + a.role + ' : PIN incorrect refusé (« PIN incorrect. »)', !r.ok && r.code === 'permission-denied' && r.msg === 'PIN incorrect.', r.code + ':' + r.msg);
  }
  ok('1.2 PIN incorrects : AUCUNE fiche users_private créée (aucune migration, aucun appareil)', (await db.collection('users_private').get()).size === 0);
  ok('1.3 PIN incorrects : anciennes empreintes publiques inchangées', (await Promise.all(ACCOUNTS.map(async a => (await pub(a.id)) === sha(a.pin)))).every(Boolean));
  ok('1.4 Chaque échec est compté (1 tentative), sans verrouillage', (await Promise.all(ACCOUNTS.map(async a => { const t = await attempts(a.id); return t && t.count === 1 && !t.lockedUntilMs; }))).every(Boolean));

  out('\n--- 2. Connexion correcte : hash scrypt v2 créé, rôles différenciés ---');
  const tokens = {};
  for (const a of [K, A, T3]) {
    const r = await login(a, a.pin);
    ok('2.1 ' + a.name + ' : bon PIN (ancien SHA-256) → connexion réussie', r.ok && typeof r.r.token === 'string', JSON.stringify(r).slice(0, 160));
    if (!r.ok) continue;
    tokens[a.id] = r.r.token;
    const c = claimsOf(r.r.token);
    ok('2.2 ' + a.name + ' : jeton serveur, claims role=' + a.role + ' et userId corrects', c.claims && c.claims.role === a.role && c.claims.userId === a.id && c.uid.indexOf('pinuser_' + a.id + '__') === 0, JSON.stringify(c.claims));
    const p = await priv(a.id);
    ok('2.3 ' + a.name + ' : hash scrypt v2 créé dans users_private (+ empreinte de transition, appareil enregistré)', p && C.isV2(p.pinHash) && p.pinAlgo === 'v2-scrypt' && p.pin === sha(a.pin) && Object.keys(p.devices || {}).length === 1);
    ok('2.4 ' + a.name + ' : le nouveau hash vérifie le bon PIN et refuse les autres', await C.verifyV2(a.pin, p.pinHash, PEPPER) && !(await C.verifyV2(WRONG, p.pinHash, PEPPER)));
    ok('2.5 ' + a.name + ' : compteur d\'échecs remis à zéro après succès', (await attempts(a.id)) === null);
    ok('2.6 ' + a.name + ' : ancienne empreinte PAS supprimée de users par la connexion (retrait réservé à la purge, après confirmation du v2)', (await pub(a.id)) === sha(a.pin));
  }
  const kc = claimsOf(tokens[K.id]).claims, ac = claimsOf(tokens[A.id]).claims, tc = claimsOf(tokens[T3.id]).claims;
  ok('2.7 Kevin et Alban = responsable, technicien = technicien (claims signés serveur)', kc.role === 'responsable' && ac.role === 'responsable' && tc.role === 'technicien');

  out('\n--- 3. Seconde connexion sur compte migré : nouveau mécanisme UNIQUEMENT ---');
  const kHash = (await priv(K.id)).pinHash;
  let r = await login(K, K.pin);
  ok('3.1 Seconde connexion réussie, hash v2 NON recalculé (aucune re-migration)', r.ok && (await priv(K.id)).pinHash === kHash);
  // Preuve : on rend les anciens champs FAUX (public ET copie privée) → seul le v2 compte.
  await db.collection('users').doc(K.id).update({ pin: sha(WRONG) });
  await db.collection('users_private').doc(K.id).update({ pin: sha(WRONG) });
  r = await login(K, WRONG);
  ok('3.2 Anciens champs falsifiés avec un autre PIN : ce PIN est REFUSÉ (anciens champs ignorés)', !r.ok && r.msg === 'PIN incorrect.', r.code + ':' + r.msg);
  r = await login(K, K.pin);
  ok('3.3 …le vrai PIN passe toujours (vérifié par le hash scrypt v2 seul)', r.ok && (await priv(K.id)).pinHash === kHash);
  await db.collection('users').doc(K.id).update({ pin: sha(K.pin) });
  await db.collection('users_private').doc(K.id).update({ pin: sha(K.pin) });
  r = await login(K, '9999');
  ok('3.4 PIN incorrect sur compte migré : refusé, hash v2 inchangé', !r.ok && (await priv(K.id)).pinHash === kHash);

  out('\n--- 4. Interruptions : jamais de blocage définitif ---');
  // 4.1 Panne pendant l'écriture du hash v2 (conversion).
  let restore = failOnce(d => d && typeof d.pinHash === 'string');
  r = await login(T1, T1.pin);
  ok('4.1 Panne pendant la conversion v2 : la connexion RÉUSSIT quand même (conversion différée)', restore() && r.ok && typeof r.r.token === 'string');
  let p1 = await priv(T1.id);
  ok('4.2 …aucun hash v2 partiel, ancienne empreinte conservée (users et compte utilisables)', p1 && !p1.pinHash && (await pub(T1.id)) === sha(T1.pin));
  r = await login(T1, T1.pin);
  ok('4.3 Connexion suivante : conversion v2 effectuée', r.ok && C.isV2((await priv(T1.id)).pinHash));
  // 4.4 Panne pendant l'enregistrement de l'appareil (après la conversion).
  restore = failOnce(d => d && d.devices);
  r = await login(T2, T2.pin);
  ok('4.4 Panne pendant l\'enregistrement de l\'appareil : refus TEMPORAIRE « indisponible » (pas « PIN incorrect »)', restore() && !r.ok && r.code === 'unavailable', r.code + ':' + r.msg);
  const t2Hash = ((await priv(T2.id)) || {}).pinHash;
  ok('4.5 …le hash v2 déjà écrit est valide ; aucune tentative comptée contre l\'utilisateur', C.isV2(t2Hash) && (await attempts(T2.id)) === null);
  r = await login(T2, T2.pin);
  ok('4.6 Nouvel essai : connexion réussie via le hash v2 (non recalculé)', r.ok && (await priv(T2.id)).pinHash === t2Hash);
  // 4.7 Verrouillage après 5 erreurs : temporaire (≤ 10 min), puis conversion normale.
  for (let i = 0; i < 5; i++) await login(T4, WRONG);
  const lk = await attempts(T4.id);
  r = await login(T4, T4.pin);
  ok('4.7 5 erreurs : verrouillage TEMPORAIRE (≤ 10 min), même le bon PIN attend', lk && lk.lockedUntilMs > Date.now() && lk.lockedUntilMs - Date.now() <= 600000 && !r.ok && r.code === 'resource-exhausted');
  ok('4.8 …pendant le verrouillage, aucune migration', !((await priv(T4.id)) || {}).pinHash);
  await db.collection('pin_attempts').doc(T4.id).update({ lockedUntilMs: Date.now() - 1 }); // fin du délai (simulée)
  r = await login(T4, T4.pin);
  ok('4.9 Délai écoulé : bon PIN accepté et conversion v2 effectuée', r.ok && C.isV2((await priv(T4.id)).pinHash));

  out('\n--- 5. Migration par script : interrompue puis répétée ---');
  const before = {};
  for (const a of ACCOUNTS) before[a.id] = ((await priv(a.id)) || {}).pinHash || null;
  let n = 0;
  let crashed = false;
  try { await runMigrationV2(Object.assign(quiet(), { db, admin, dryRun: false, pepper: PEPPER, _afterEach: () => { if (++n === 2) throw new Error('interruption simulée'); } })); }
  catch (e) { crashed = /interruption simulée/.test(e.message); }
  ok('5.1 Migration interrompue en cours de route (arrêt brutal simulé)', crashed);
  const mid = {};
  for (const a of ACCOUNTS) mid[a.id] = ((await priv(a.id)) || {}).pinHash || null;
  ok('5.2 …les comptes déjà en v2 n\'ont pas été modifiés par le script', ACCOUNTS.every(a => !before[a.id] || mid[a.id] === before[a.id]));
  ok('5.3 …tout compte non encore traité reste connectable (ancienne empreinte intacte)', (await Promise.all(ACCOUNTS.map(async a => mid[a.id] || (await pub(a.id)) === sha(a.pin)))).every(Boolean));
  const s1 = await runMigrationV2(Object.assign(quiet(), { db, admin, dryRun: false, pepper: PEPPER }));
  ok('5.4 Reprise : migration terminée, 7 comptes en v2, 0 erreur', s1.errors.length === 0 && (await Promise.all(ACCOUNTS.map(async a => C.isV2(((await priv(a.id)) || {}).pinHash)))).every(Boolean));
  const after1 = {};
  for (const a of ACCOUNTS) after1[a.id] = (await priv(a.id)).pinHash;
  const s2 = await runMigrationV2(Object.assign(quiet(), { db, admin, dryRun: false, pepper: PEPPER }));
  ok('5.5 Migration répétée : 7 « déjà v2 », 0 conversion, hash inchangés (idempotent)', s2.alreadyV2.length === 7 && s2.converted.length === 0 &&(await Promise.all(ACCOUNTS.map(async a => (await priv(a.id)).pinHash === after1[a.id]))).every(Boolean));
  for (const a of [T5]) {
    r = await login(a, a.pin);
    ok('5.6 Compte migré par le script (sans connexion préalable) : connexion avec son PIN', r.ok);
  }

  out('\n--- 6. Retrait de l\'ancienne empreinte publique : APRÈS confirmation du v2 ---');
  const purge = await runPurge(Object.assign(quiet(), { db, admin, dryRun: false }));
  ok('6.1 Purge : 7 empreintes publiques retirées (hash v2 confirmé pour chacun)', purge.purged.length === 7 && purge.keptNoPrivatePin.length === 0);
  ok('6.2 Plus aucun PIN ni empreinte dans users', (await Promise.all(ACCOUNTS.map(a => pub(a.id)))).every(v => v === undefined));
  let allOk = true;
  for (const a of ACCOUNTS) { const x = await login(a, a.pin); if (!x.ok) allOk = false; }
  ok('6.3 Après purge : les 7 comptes se connectent (v2 seul)', allOk);

  out('\n--- 7. Aucune fuite de PIN ni d\'empreinte dans les journaux ---');
  const secrets = [];
  for (const a of ACCOUNTS) { secrets.push(sha(a.pin)); const p = await priv(a.id); secrets.push(p.pinHash, p.pinHash.split('$').pop(), p.pinHash.split('$')[5]); }
  const joined = LOGS.join('\n');
  ok('7.1 Journaux capturés (' + LOGS.length + ' lignes) : aucune empreinte SHA-256, aucun hash v2 (ni sel, ni empreinte)', LOGS.length > 0 && secrets.every(s => s && joined.indexOf(s) === -1));
  const pinLeak = ACCOUNTS.map(a => a.pin).concat([WRONG]).filter(pin => new RegExp('(^|[^0-9])' + pin + '([^0-9]|$)').test(joined.replace(/\d{5,}/g, '')));
  ok('7.2 Aucun PIN (synthétique) dans les journaux', pinLeak.length === 0, pinLeak.join(','));
  ok('7.3 La clé secrète PIN_PEPPER n\'apparaît jamais', joined.indexOf(PEPPER) === -1);

  out('\n--- 8. Règles Firestore après migration (vraies règles, vraies sessions) ---');
  const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
  const env = await initializeTestEnvironment({ projectId: 'demo-maintix-lot-a-rules', firestore: { rules: RULES, host: '127.0.0.1', port: 8090 } });
  await env.clearFirestore();
  // État RÉEL après migration (users sans pin, users_private avec appareils) recopié.
  await env.withSecurityRulesDisabled(async (x) => {
    // Horodatages Admin SDK → nombres (types non transférables entre SDK) ; le reste à l'identique.
    const plain = (o) => JSON.parse(JSON.stringify(o, (k, v) => (v && typeof v === 'object' && typeof v.toMillis === 'function') ? v.toMillis() : v));
    for (const c of ['users', 'users_private']) for (const d of (await db.collection(c).get()).docs) await x.firestore().collection(c).doc(d.id).set(plain(d.data()));
    await x.firestore().collection('week_templates').doc('wt1').set({ name: 'Semaine', active: true, archived: false, version: 1, order: 1, columns: [{ id: 'c' }], days: { lundi: [] } });
  });
  const nowS = Math.floor(Date.now() / 1000);
  // Session = uid d'appareil réellement émis par verifyPin + claims du jeton.
  const ctxFor = (a) => {
    const dev = claimsOf(tokens[a.id]).uid;
    if (!Object.prototype.hasOwnProperty.call(ACCOUNTS_DEVICES[a.id] || {}, dev)) throw new Error('appareil non enregistré pour ' + a.role);
    return env.authenticatedContext(dev, { firebase: { sign_in_provider: 'custom' }, auth_time: nowS, role: a.role, userId: a.id });
  };
  const ACCOUNTS_DEVICES = {};
  for (const a of ACCOUNTS) ACCOUNTS_DEVICES[a.id] = (await priv(a.id)).devices || {};
  const kev = ctxFor(K), alb = ctxFor(A), tech = ctxFor(T3);
  const anon = env.authenticatedContext('anon-x', { firebase: { sign_in_provider: 'anonymous' } });
  const adm = env.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const tpl = { name: 'Nouvelle', active: true, archived: false, version: 1, order: 2, columns: [{ id: 'c' }], days: { mardi: [] } };
  await (async () => {
    const chk = async (label, fn) => { try { await fn(); ok(label, true); } catch (e) { ok(label, false, String(e.message).slice(0, 120)); } };
    await chk('8.1 users_private : lecture REFUSÉE à Kevin (responsable)', () => assertFails(kev.firestore().collection('users_private').doc(K.id).get()));
    await chk('8.2 users_private : lecture REFUSÉE au technicien et à l\'Administrateur (navigateur)', async () => { await assertFails(tech.firestore().collection('users_private').doc(T3.id).get()); await assertFails(adm.firestore().collection('users_private').doc(T3.id).get()); });
    await chk('8.3 users_private : écriture REFUSÉE (même sa propre fiche)', () => assertFails(tech.firestore().collection('users_private').doc(T3.id).set({ pinHash: 'x' }, { merge: true })));
    await chk('8.4 users : profils lisibles, SANS aucun champ pin', async () => { const s = await assertSucceeds(anon.firestore().collection('users').get()); if (s.docs.some(d => d.data().pin !== undefined)) throw new Error('pin encore présent'); });
    await chk('8.5 Technicien : s\'attribuer le rôle responsable REFUSÉ', () => assertFails(tech.firestore().collection('users').doc(T3.id).update({ role: 'responsable', rank: 'responsable' })));
    await chk('8.6 Technicien : réécrire un champ pin dans users REFUSÉ', () => assertFails(tech.firestore().collection('users').doc(T3.id).update({ pin: 'abc' })));
    await chk('8.7 Technicien : modifier la fiche d\'un autre REFUSÉ', () => assertFails(tech.firestore().collection('users').doc(T1.id).update({ color: 'red' })));
    // Phase A : sur SA fiche, un technicien ne modifie que pseudo / avatarUrl
    // (planningOrder, nom, état : responsables et administrateurs).
    await chk('8.8 Technicien : modifier SA fiche (pseudo) autorisé', () => assertSucceeds(tech.firestore().collection('users').doc(T3.id).update({ pseudo: 'T3' })));
    await chk('8.9 Semaines types : Kevin crée un modèle', () => assertSucceeds(kev.firestore().collection('week_templates').doc('k1').set(tpl)));
    await chk('8.10 Semaines types : Alban lit et modifie', async () => { await assertSucceeds(alb.firestore().collection('week_templates').doc('wt1').get()); await assertSucceeds(alb.firestore().collection('week_templates').doc('wt1').update({ name: 'Semaine A', version: 2 })); });
    await chk('8.11 Semaines types : technicien REFUSÉ (lecture et écriture)', async () => { await assertFails(tech.firestore().collection('week_templates').doc('wt1').get()); await assertFails(tech.firestore().collection('week_templates').doc('t1').set(tpl)); });
    await chk('8.12 Semaines types : ancienne session anonyme REFUSÉE', () => assertFails(anon.firestore().collection('week_templates').doc('wt1').get()));
    const forged = env.authenticatedContext('pinuser_tech-3-fictif__faux', { firebase: { sign_in_provider: 'custom' }, auth_time: nowS, role: 'responsable', userId: T3.id });
    await chk('8.13 Jeton falsifié (rôle responsable, appareil non enregistré) : fiche d\'un autre ET sa « propre » fiche REFUSÉES', async () => { await assertFails(forged.firestore().collection('users').doc(T1.id).update({ color: 'blue' })); await assertFails(forged.firestore().collection('users').doc(T3.id).update({ planningOrder: 5 })); });
    await chk('8.13b Témoin : vrai responsable (Kevin, appareil enregistré) modifie la fiche d\'un autre (même opération) AUTORISÉ', () => assertSucceeds(kev.firestore().collection('users').doc(T1.id).update({ color: 'blue' })));
    await chk('8.14 Semaines types : jeton falsifié (appareil non enregistré) REFUSÉ ; témoin : vrai responsable (Kevin) lit le modèle', async () => { await assertFails(forged.firestore().collection('week_templates').doc('wt1').get()); await assertSucceeds(kev.firestore().collection('week_templates').doc('wt1').get()); });
  })();
  await env.cleanup();

  Object.assign(console, orig); console.error = origErr;
  out('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { try { console.error = process.stderr.write.bind(process.stderr); } catch (x) {} process.stderr.write('ERREUR FATALE ' + ((e && e.stack) || e) + '\n'); process.exit(1); });
