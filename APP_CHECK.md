# Maintix — Firebase App Check (Lot A.1)

App Check garantit que les appels aux fonctions serveur de l'authentification PIN
proviennent de **l'application web Maintix** (et non d'un script ou d'un outil
externe). Il complète — sans les remplacer — le PIN, les sessions (30 jours,
révocation, appareils enregistrés) et le verrouillage anti-force brute.

> Ce document ne contient **aucune clé réelle**. Aucune configuration de
> production n'a été créée ni modifiée lors des Lots A / A.1.

## 1. Ce qui est en place dans le code

| Élément | Fichier | État |
|---|---|---|
| SDK App Check compat 10.12.0 (chargé juste après `firebase-app-compat`) | `index.html` | ✔ |
| Activation immédiatement après `firebase.initializeApp` | `assets/js/firebase-config.js` | ✔ |
| Production : fournisseur **reCAPTCHA Enterprise** (`MX_APPCHECK_SITE_KEY`) | `assets/js/firebase-config.js` | ✔ — **clé à renseigner** (vide = App Check inactif, signalé en console, connexion PIN non bloquée tant que l'imposition est désactivée) |
| Développement local (localhost / 127.0.0.1 uniquement) : jeton de débogage | `assets/js/firebase-config.js` | ✔ |
| Jeton de débogage refusé / supprimé sur tout autre domaine | `assets/js/firebase-config.js` | ✔ |
| Imposition **pilotée par le paramètre `APP_CHECK_ENFORCE`** sur `verifyPin`, `setOwnPin`, `resetUserPin`, `initUserPin`, `setUserRole`, `endSession` — **false par défaut** (et false si la variable est absente) | `functions/pin-auth.js`, `functions/.env.maintix-c9dbd` | ✔ |
| Mesure systématique (journal `appCheckMonitor` : `VALID`, `MISSING_OR_INVALID`, `OTHER_APP`) | `functions/pin-auth.js` | ✔ |
| Une fois imposé : `enforceAppCheck` (Firebase) + `_assertAppCheck` (jeton émis pour l'application web Maintix, `APP_CHECK_APP_IDS`) | `functions/pin-auth.js` | ✔ |
| Message clair si l'application n'est pas vérifiée (« Vérification de l'application impossible… », jamais « PIN incorrect ») | `assets/js/auth.js` | ✔ |

**Règle de sécurité :** `APP_CHECK_ENFORCE` ne doit passer à `true` **qu'après**
les étapes 2 à 4 **et** des mesures concluantes (étape 6, phase 3). Avec la
clé vide et l'imposition active, **toute connexion PIN serait refusée**.

## 2. Créer la clé reCAPTCHA Enterprise (Google Cloud Console)

1. Console Google Cloud, projet **maintix-c9dbd** → *Sécurité* → *reCAPTCHA*
   (activer l'API reCAPTCHA Enterprise si demandé). **Vérifier la tarification
   en vigueur avant d'activer** (un quota gratuit mensuel existe ; voir § 9).
2. *Créer une clé* :
   - type de plateforme : **Site Web** ;
   - domaines : `maintix-c9dbd.web.app`, `maintix-c9dbd.firebaseapp.com`, et
     tout domaine personnalisé réellement utilisé (ainsi que les domaines des
     canaux de prévisualisation Hosting si vous en utilisez) ;
   - **ne pas** ajouter `localhost` (le local utilise un jeton de débogage) ;
   - défi par case à cocher : **désactivé** (clé basée sur un score, invisible
     pour Kevin, Alban et les techniciens).
3. Noter l'**ID de clé** : c'est la **clé publique du site** (elle n'est pas
   secrète). Ne jamais copier de clé privée / clé d'API serveur dans le code client.

## 3. Enregistrer l'application web dans App Check (Firebase Console)

1. Console Firebase → *App Check* → onglet *Applications*.
2. Choisir l'application web Maintix (`1:98524288307:web:681d2df0c7ac216caf9a46`).
3. Fournisseur : **reCAPTCHA Enterprise** → coller l'ID de clé de l'étape 2 →
   durée de vie du jeton : 1 heure (valeur par défaut) → *Enregistrer*.
4. **Ne pas** cliquer sur « Appliquer » (enforce) pour Firestore / Authentication
   à ce stade : voir étape 6.

## 4. Renseigner la clé publique du site

Dans `assets/js/firebase-config.js` :

```js
const MX_APPCHECK_SITE_KEY = '<ID de clé reCAPTCHA Enterprise>';
```

Le fichier ne doit contenir **que** cette clé publique. Si l'application web
change un jour d'identifiant, ou si une autre application (Android, iOS) doit
appeler ces fonctions, ajouter son identifiant dans `APP_CHECK_APP_IDS`
(`functions/pin-auth.js`).

## 5. Développement local : jeton de débogage

Le mode débogage n'est actif **que** sur `localhost` / `127.0.0.1` ; sur tout
autre domaine, un jeton de débogage est supprimé et ignoré.

1. Ouvrir Maintix en local. Sans jeton enregistré, la console du navigateur
   affiche `App Check debug token: <valeur>` (généré par le SDK).
2. Console Firebase → *App Check* → *Applications* → menu ⋮ de l'application web
   → *Gérer les jetons de débogage* → *Ajouter* → coller la valeur → nommer le
   poste (ex. « PC de Kevin — dev »).
3. Dans le navigateur local :
   `localStorage.setItem('mx_appcheck_debug_token', '<valeur>')` puis recharger.
4. Un jeton de débogage donne accès comme l'application : **ne jamais** le
   partager, le committer, ni l'utiliser ailleurs qu'en local ; le **révoquer**
   dans la console quand le poste n'en a plus besoin.

À savoir :
- en mode débogage, un jeton **non enregistré** bloque toute l'application
  locale (le SDK propage l'échec à Auth et Firestore) — ce n'est pas le cas en
  production, où seul l'appel protégé est concerné ;
- l'échange du jeton de débogage interroge le service App Check réel du projet.
  Les tests automatisés, eux, **simulent** cet échange (aucune requête réelle) ;
- tests sur émulateur avec imposition : fichier temporaire
  `functions/.env.local` (`APP_CHECK_ENFORCE=true`), ignoré par Git, à supprimer
  après les tests.

## 6. Activation progressive (ordre obligatoire)

La version actuellement en production n'appelle **aucune** fonction PIN (PIN
vérifié dans le navigateur). Le nouveau client, lui, **exige** `verifyPin` :
hébergement, fonctions et règles du Lot A doivent donc partir **ensemble**.

1. **Phase 1 — Lot A, App Check NON imposé** (`APP_CHECK_ENFORCE=false`).
   Prérequis du § 8. Déployer, dans la fenêtre de maintenance du Lot A, les
   fonctions, puis les règles, puis l'hébergement (procédure version / service
   worker). La clé reCAPTCHA peut être encore vide : les appels sont mesurés
   (`MISSING_OR_INVALID`) mais jamais bloqués par App Check.
2. **Phase 2 — clé reCAPTCHA Enterprise.** Étapes 2, 3 et 4, puis redéployer
   **uniquement l'hébergement**. Mesurer :
   - Cloud Logging : entrées `jsonPayload.appCheckMonitor` des fonctions PIN
     (attendu : `VALID`), et
     `labels."firebase-log-type"="callable-request-verification"` ;
   - Console Firebase → *App Check* → *API* : part des requêtes vérifiées pour
     Firestore et Authentication.
   Attendre que **pratiquement toutes** les requêtes soient `VALID` (chaque
   tablette / téléphone doit avoir reçu la nouvelle version).
3. **Phase 3 — imposer sur les fonctions.** Passer `APP_CHECK_ENFORCE=true`
   dans `functions/.env.maintix-c9dbd`, redéployer **uniquement les fonctions**
   PIN, surveiller les refus.
4. **Phase 4 (décision séparée, liée au Lot B).** Imposer App Check sur
   Firestore et Authentication depuis la console, après mesure.

Retour arrière de la phase 3 : remettre `APP_CHECK_ENFORCE=false` et
redéployer les fonctions (aucune perte de données, aucune session perdue).

## 7. Protection contre le rejeu

Jetons à usage unique (`consumeAppCheckToken`) : non activés ; envisageables
plus tard pour `verifyPin`.

## 8. Avant tout déploiement — liste de contrôle

- [ ] Projet sur la formule **Blaze** (obligatoire pour Cloud Functions 2e
      génération et Secret Manager) — **décision de facturation de
      l'utilisateur**, voir § 9.
- [ ] Secret `PIN_PEPPER` créé dans Secret Manager (valeur aléatoire ≥ 32
      caractères, **jamais** une clé `test-pepper-…`, refusée hors émulateur).
- [ ] Compte de service des fonctions : rôle « Créateur de jetons du compte de
      service » (`roles/iam.serviceAccountTokenCreator`), requis par
      `createCustomToken`.
- [ ] `functions/.env.maintix-c9dbd` : `APP_CHECK_ENFORCE=false` (phases 1–2).
- [ ] **Administrateur désigné AVANT le déploiement des règles / fonctions**
      (correctif B1, § 11) : sans claim `mxAdmin`, plus aucun accès
      Administrateur. Autorisation explicite et séparée requise.
- [ ] Migration des PIN (`scripts/migrate-pins-v2.js`) : simulation relue.
- [ ] Prévenir l'équipe : une nouvelle saisie du PIN sera demandée une fois.
- [ ] Phase 3 seulement : clé reCAPTCHA renseignée, application enregistrée,
      mesures `VALID` concluantes.
- [ ] Si une politique de sécurité de contenu (CSP) est ajoutée un jour :
      autoriser `https://www.google.com/recaptcha/`, `https://www.gstatic.com/recaptcha/`
      et `https://content-firebaseappcheck.googleapis.com`.

## 9. Coûts à vérifier (aucune activation faite)

- **Cloud Functions / Secret Manager** : exigent la formule Blaze (paiement à
  l'usage, avec quotas gratuits). Si des fonctions Maintix (rappels, DJU)
  tournent déjà en production, le projet est déjà en Blaze — à vérifier dans
  Console Firebase → *Utilisation et facturation*.
- **reCAPTCHA Enterprise** : facturé par évaluation au-delà d'un quota gratuit
  mensuel. App Check en demande environ une par appareil et par heure
  d'utilisation (durée de vie du jeton : 1 h). Vérifier le quota et le tarif
  en vigueur sur la page de tarification de Google Cloud avant l'étape 2.
- Définir une **alerte de budget** dans Google Cloud avant la phase 2.

## 10. Limites des tests sur émulateurs

- L'émulateur Functions **ne vérifie pas la signature** des jetons (App Check
  comme Auth) : il les décode seulement. Un jeton **mal formé** y est considéré
  comme valide par Firebase — c'est `_assertAppCheck` qui le refuse en mode
  imposé (prouvé par les tests). En production, le SDK Admin vérifie
  signature, émetteur, audience et expiration.
- Il n'existe pas d'émulateur App Check : l'échange du jeton de débogage est
  simulé dans le test de bout en bout ; le fournisseur reCAPTCHA Enterprise
  n'est pas exécuté dans les tests (son activation est vérifiée par test unitaire).
- Les métriques App Check et l'imposition sur Firestore / Authentication ne
  sont pas testables localement.

## 11. Administrateurs autorisés (correctif B1)

Un compte n'est **Administrateur** que s'il cumule une session **e-mail / mot
de passe** et le claim **`mxAdmin: true`**. Même politique dans
`firestore.rules` (`isAdmin`), `functions/pin-auth.js` (`_isTrustedAdmin`) et
`assets/js/auth.js`. Un compte e-mail ordinaire — même à l'adresse vérifiée —
n'a **aucun** droit ; un jeton PIN ou anonyme non plus, quels que soient ses
claims. Le Super-admin exige en plus l'adresse du propriétaire.

Kevin, Alban et les techniciens ne sont pas concernés : connexion PIN
inchangée, rôles `responsable` / `technicien` portés par `verifyPin`.

Le claim est posé **uniquement** par `scripts/set-admin-claim.js` (Admin SDK,
identifiants du propriétaire du projet) — jamais automatiquement :

```
# simulation (défaut) : affiche le compte (adresse masquée), aucun changement
node scripts/set-admin-claim.js --email <adresse> --project maintix-c9dbd
# attribution — autorisation explicite requise
node scripts/set-admin-claim.js --email <adresse> --project maintix-c9dbd --execute --allow-production
# liste / retrait (le retrait révoque aussi les sessions du compte)
node scripts/set-admin-claim.js --list --project maintix-c9dbd
node scripts/set-admin-claim.js --uid <uid> --revoke --project maintix-c9dbd --execute --allow-production
```

- Seuls les comptes avec connexion e-mail / mot de passe sont acceptés ; les
  autres claims du compte sont conservés.
- Après attribution : se déconnecter puis se reconnecter (nouveau jeton).
- Après retrait : un jeton déjà émis reste accepté par les règles au plus 1 h.
- **Ordre** : poser le claim **avant** de déployer les nouvelles règles et
  fonctions, sinon l'accès Administrateur est perdu jusqu'à son attribution.
- Défense complémentaire recommandée : désactiver l'inscription libre
  (Console Firebase → Authentication → Settings → User actions).
