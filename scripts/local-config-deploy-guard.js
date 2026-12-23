#!/usr/bin/env node
// Garde-fou de firebase.local.json (correctif B1, audit final PR #1).
//
// firebase.local.json est la configuration LOCALE des émulateurs. Elle ne
// fixe aucun projet : sans --project, la CLI Firebase prendrait le projet
// par défaut de .firebaserc (Production). Chaque cible déployable de
// firebase.local.json (hosting, firestore, storage, functions) appelle ce
// script en « predeploy » : tout « firebase deploy --config
// firebase.local.json » vers un projet autre que demo-* est REFUSÉ avant
// la moindre préparation ou publication. Les émulateurs n'exécutent jamais
// les predeploy : emulators:start / emulators:exec ne sont pas concernés.
//
// La commande du predeploy ne doit contenir aucun « = » : la CLI la passe à
// cross-env-shell, qui interpréterait « x=y » comme une affectation de
// variable et n'exécuterait rien (code 0, garde-fou contourné).
//
// La CLI fournit le projet visé dans GCLOUD_PROJECT
// (firebase-tools lib/deploy/lifecycleHooks.js).
'use strict';

function check(project) {
  const p = typeof project === 'string' ? project : '';
  if (p.indexOf('demo-') === 0) return { ok: true, project: p };
  return {
    ok: false,
    project: p,
    message: 'firebase.local.json est une configuration LOCALE (emulateurs) : '
      + 'deploiement refuse vers le projet "' + (p || '(vide)') + '". '
      + 'Seuls les projets demo-* sont acceptes. Pour la Production, utilisez firebase.json.',
  };
}

if (require.main === module) {
  const r = check(process.env.GCLOUD_PROJECT);
  if (!r.ok) {
    console.error(r.message);
    process.exit(2);   // 2 et non 1 : sous Windows, cross-spawn (via la CLI) lit un code 1 comme « commande introuvable »
  }
}

module.exports = { check };
