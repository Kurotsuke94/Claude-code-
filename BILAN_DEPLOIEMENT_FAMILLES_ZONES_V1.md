# Bilan final de déploiement — Maintix Familles et Zones V1

**Date :** 28 décembre 2026  
**Projet Firebase :** `maintix-c9dbd`  
**Site Production :** https://maintix-c9dbd.web.app  
**Version publiée :** `2026.12.28.162928`  
**Numéro de build :** `20261228162928`  
**Commit de référence :** `98f8de1ee3f5bdb6b4d89ce3e92403ccc773c4a7`

Toutes les heures sont en UTC. Heure de Paris = UTC + 1 h.

## 1. Résumé exécutif

Le déploiement de Familles et Zones V1 est terminé en Production.

Les trois composants nécessaires ont été publiés dans cet ordre :

1. Règles Firestore.
2. Fonction Cloud `commitStockCheck`.
3. Firebase Hosting.

Les vérifications post-déploiement, faites en lecture seule, n'ont révélé aucune anomalie bloquante :

- le site sert le code attendu et ses ressources sont accessibles ;
- les règles et les fonctions sont conformes ;
- aucune migration automatique des articles n'a eu lieu.

**Verdict : OK avec réserves.**

Réserve principale : les tests fonctionnels qui exigent une connexion réelle par PIN, avec les différents profils utilisateurs, **n'ont pas été réalisés**. Ils ont été écartés volontairement pendant l'audit en lecture seule.

## 2. Sauvegarde préalable

Un export complet de Firestore Production a été réalisé avant le déploiement.

- **Bucket :** `gs://maintix-c9dbd-sauvegardes`
- **Chemin :** `firestore/maintix-avant-familles-zones-20261228-1634`
- **Statut :** `SUCCESSFUL`
- **Documents exportés :** 17 137
- **Fichiers :** 130
- **Volume approximatif :** 28,6 Mo
- **Début :** 28/12/2026 à 15:34:38 UTC
- **Fin :** 28/12/2026 à 15:35:08 UTC

L'export est disponible dans le bucket. **Aucune restauration réelle n'a été testée.**

### Commande de restauration (à titre documentaire uniquement)

```
gcloud firestore import gs://maintix-c9dbd-sauvegardes/firestore/maintix-avant-familles-zones-20261228-1634 --project=maintix-c9dbd
```

> ⚠️ **Attention :** un import peut écraser les documents existants portant les mêmes identifiants. Cette commande n'a pas été exécutée et ne doit pas être lancée sans procédure de restauration validée.

## 3. Déploiements réalisés

### 3.1 Règles Firestore

**Statut : déployé**

- **Ruleset actif :** `cf3336b1-3b0b-438b-a4ea-e529cc3155fd`
- **Publication :** 28/12/2026 à 15:44:59 UTC
- **Contrôle :** le ruleset actif a été relu en Production. Il est identique au fichier `firestore.rules` du commit de référence.
- **Retour arrière possible :** le ruleset précédent, `ec49ad26-7637-4c2b-b51a-fad3de19bbdb`, reste disponible dans l'historique.

Le ruleset déployé contient les règles de gestion des familles et zones, notamment les accès aux collections `stock_families` et `stock_zones` :

- lecture par les utilisateurs de l'application ;
- création réservée aux responsables et aux administrateurs.

La compilation a relevé quatre avertissements, aux lignes 126, 127, 834 et 2004. Ils existaient déjà avant cette release et n'ont pas bloqué le déploiement.

### 3.2 Fonction Cloud `commitStockCheck`

**Statut : déployé**

- **Région :** `europe-west1`
- **Runtime :** Node.js 22, 2e génération
- **Révision active :** `commitstockcheck-00002`
- **Publication :** 28/12/2026 à 16:09:43 UTC (version précédente : 21/12/2026 à 23:05 UTC)
- **Paramètre `APP_CHECK_ENFORCE` :** `false`, valeur identique à celle d'avant le déploiement

Seule cette fonction a été mise à jour. Les 17 autres fonctions sont restées inchangées.

Le déploiement n'a déclenché aucune validation d'inventaire ni aucune écriture de données.

### 3.3 Firebase Hosting

**Statut : déployé**

- **URL :** https://maintix-c9dbd.web.app
- **Début :** 28/12/2026 à 16:29:24 UTC
- **Fin :** 28/12/2026 à 16:29:36 UTC
- **Fichiers :** 88 fichiers dans la version publiée, dont 11 nouveaux envoyés

Identifiants de la version publiée :

- `MX_VERSION` : `2026.12.28.162928`
- `MX_BUILD` : `20261228162928`
- `MX_BUILD_STAMP` : `20261228162928`

Le site sert le contenu du commit `98f8de1`. Seuls `version.js` et `sw.js` diffèrent : ils sont régénérés automatiquement par le script de pré-déploiement.

Aucune autre ressource Firebase n'a été déployée pendant cette étape : ni règles, ni fonctions, ni Storage, ni index.

## 4. Vérifications post-déploiement

### Site et ressources

- `/`, `/index.html` et `/stock` répondent en HTTP 200.
- Les 67 ressources référencées dans `index.html` répondent en HTTP 200.
- Les fichiers JavaScript et CSS de Familles/Zones sont servis aux bonnes versions :

  | Fichier | Version |
  |---|---|
  | `stock-taxonomy.js` | `v=2` |
  | `stock-taxonomy-ui.js` | `v=3` |
  | `stock-taxonomy.css` | `v=3` |
  | `stock-core.js` | `v=4` |
  | `db.js` | `v=251` |
  | `orders.js` | `v=217` |
  | `app.js` | `v=224` |

- Les contenus servis correspondent au commit de référence. Seuls les fichiers de version générés automatiquement font exception.
- Contrôle dans un navigateur, sans session et avec les services Firebase bloqués :
  - aucune erreur JavaScript ;
  - les modules Familles/Zones sont présents.

### PWA et cache

- `version.js` et `sw.js` exposent le même numéro de build, `20261228162928`.
- Les 65 entrées du pré-cache répondent en HTTP 200, dont les 3 fichiers Familles/Zones.
- `sw.js` et `version.js` sont servis avec l'en-tête `Cache-Control: no-cache`.
- Les autres ressources sont versionnées : chacune a sa propre URL (`?v=`).

Un appareil qui garde l'application ouverte peut rester sur la version v213 jusqu'à son rechargement ou jusqu'à l'activation du nouveau service worker. Cette ancienne version reste compatible avec les nouvelles règles.

### Firebase et journaux

**Fenêtre contrôlée :** du 28/12/2026 à 15:40 UTC jusqu'à environ 17:05 UTC. Il s'agit d'un contrôle ponctuel : **aucune surveillance continue n'est active.**

Sur cette fenêtre, Cloud Logging, projet entier :

- aucune erreur et aucun avertissement ;
- aucune réponse HTTP supérieure ou égale à 400 ;
- aucune mention de `permission` ni de `PERMISSION_DENIED`.

Sur les sept jours précédents (du 21/12/2026 à 15:40 au 28/12/2026 à 15:40 UTC), aucune erreur n'a été trouvée non plus.

**Limite :** les refus de règles Firestore côté navigateur ne sont pas visibles dans les journaux serveur. L'absence de `PERMISSION_DENIED` dans Cloud Logging ne prouve donc pas l'absence de refus côté client (voir section 6).

La fonction `commitStockCheck` n'a reçu **aucun appel** depuis son déploiement. Son exécution réelle en Production n'est donc pas encore confirmée.

Les journaux Hosting ne sont pas disponibles dans Cloud Logging pour ce projet.

## 5. État des données Production

Contrôles réalisés en lecture seule : métadonnées et quelques champs non sensibles.

| Collection | Documents | Créés ou modifiés depuis le déploiement des règles (15:44:59 UTC) | Dernière modification |
|---|---:|---:|---|
| `stock_families` | 0 | 0 | — |
| `stock_zones` | 0 | 0 | — |
| `products` | 55 | 0 | 15/11/2026 |
| `stock_checks` | 3 | 0 | 23/12/2026 |
| `stock_movements` | 0 | 0 | — |
| `orders` | 1 | 0 | 30/06/2026 |
| `config` | 14 | 0 | 08/11/2026 |

Aucun article ne possède encore les champs `familyId`, `zoneId` ou `taxAt`. Les anciens champs `category` et `location` sont toujours présents sur les 55 articles.

**Conclusion : aucune migration des articles n'a été effectuée.**

Les articles existants non classés restent affichés avec la mention « à classer ».

**Création automatique de la zone système (à ne pas confondre avec une migration) :** la première création d'article dans la zone « À définir » créera automatiquement le document système `stock_zones/zone-a-definir` s'il n'existe pas. C'est le comportement prévu. Cette création ne modifie aucun article existant : ce n'est pas une migration. Elle fera seulement passer `stock_zones` de 0 à 1 document.

### Inventaires en cours

- **S.43 (19 oct. – 25 oct., document `aYvTaj0c7ntkcIoXSDKW`) :**
  - statut `in_progress`, non validé ;
  - aucun brouillon, aucune ligne d'inventaire ;
  - 0 article vérifié sur 55 ;
  - dernière modification le 22/10/2026 ; aucun changement détecté.
- **S.52 (21 déc. – 27 déc., document `IC7IKAhbXTQLYDPYChhK`) :**
  - statut `in_progress`, avec une saisie en brouillon ;
  - aucune modification détectée depuis le 23/12/2026.

Aucun inventaire n'a été validé, clôturé ou modifié pendant le déploiement ou les vérifications.

## 6. Réserves et contrôles restant à effectuer

Les vérifications en lecture seule ne permettent pas de confirmer les opérations qui exigent une session utilisateur. Les points suivants sont **non testés** :

- connexion par PIN ;
- affichage des familles et zones selon les profils ;
- création et modification d'une famille ou d'une zone ;
- permissions des profils technicien, responsable et administrateur ;
- fonctionnement réel d'un inventaire par zone avec `commitStockCheck` ;
- refus effectifs des règles Firestore côté client.

Ces tests devront être réalisés dans un cadre contrôlé, avec des données de test adaptées, sans toucher aux inventaires existants (S.43 et S.52).

Autres points connus :

- **Clé reCAPTCHA Enterprise non configurée** (`MX_APPCHECK_SITE_KEY` vide). L'avertissement existait déjà avant cette release.
- **Version de `firebase-functions` ancienne**, signalée par le CLI. À examiner séparément.
- **Appareils restés sur une ancienne version PWA** : ils doivent être rechargés.

## 7. Migration des articles

La migration n'est pas obligatoire pour commencer à utiliser Familles et Zones V1. Les anciens articles peuvent rester non classés et sont affichés comme « à classer ».

L'assistant de migration et la gestion des familles et zones sont réservés aux responsables. Ce contrôle existe dans l'interface et aussi côté règles Firestore : la création dans `stock_families` et `stock_zones` est réservée aux responsables et aux administrateurs.

L'assistant ne pourra être utilisé qu'après ces étapes :

1. traitement et validation de S.43 ;
2. vérification de l'état des inventaires en cours, dont S.52 ;
3. réalisation d'un nouvel export Firestore ;
4. aperçu du périmètre et validation explicite avant migration.

La migration ne devra pas modifier les quantités, mouvements, commandes, réceptions ou historiques.

## 8. État Git et fichiers locaux

Le code en Production correspond au commit de référence `98f8de1` (tête de la branche principale `claude/project-root-file-pnxlrx`).

Fichiers locaux du worktree de déploiement (`maintix-wt-stock-familles`), non commités :

- **`version.js` et `sw.js` :** régénérés par le hook de déploiement.
- **`functions/.env.maintix-c9dbd` :** contient uniquement `APP_CHECK_ENFORCE=false`. Il est exclu par `.git/info/exclude` du dépôt commun ; l'exclusion porte uniquement sur ce chemin précis.
- **Ce bilan.**

Aucun commit ni push supplémentaire n'a été réalisé. Aucun changement de branche et aucune fusion supplémentaire n'ont eu lieu pendant le déploiement.

## 9. Conclusion

Familles et Zones V1 est déployé en Production. Les règles Firestore, la fonction `commitStockCheck` et Hosting sont publiés. Le site sert le bon build et ses ressources répondent correctement. Les vérifications techniques n'ont détecté aucune anomalie bloquante.

Aucune migration n'a eu lieu, ni automatique ni manuelle. Les données de stock et les inventaires existants sont intacts, notamment S.43 et S.52.

**Statut final : OK avec réserves.**

Prochaine étape : une validation fonctionnelle contrôlée avec les différents profils utilisateurs. La migration générale des articles reste reportée jusqu'à la validation des inventaires en cours et à la réalisation d'une nouvelle sauvegarde.
