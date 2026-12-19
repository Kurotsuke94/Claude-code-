// ── Remise à zéro des ÉMULATEURS locaux avant une suite de tests (A8) ───────
// Chaque suite part d'un état vierge et déterministe, indépendamment de
// l'ordre d'exécution et des suites lancées avant elle dans le même
// `firebase emulators:exec`.
//
// Garde-fous (refus — exception — au moindre doute, AUCUNE requête émise) :
//   • projet obligatoirement « demo-* » (jamais un projet Firebase réel) ;
//   • FIRESTORE_EMULATOR_HOST obligatoire, hôte local uniquement
//     (127.0.0.1 / localhost / [::1]) ;
//   • Auth : vidé seulement si FIREBASE_AUTH_EMULATOR_HOST est défini, hôte
//     local uniquement.
// Les points d'accès utilisés (/emulator/v1/...) n'existent QUE sur les
// émulateurs : ils ne peuvent pas atteindre un service Firebase réel.
const http = require('http');

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

function _parseLocal(hostPort, varName) {
  if (!hostPort || typeof hostPort !== 'string') throw new Error('[emulator-reset] ' + varName + ' absent : refus (émulateur requis).');
  const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(hostPort.trim());
  if (!m) throw new Error('[emulator-reset] ' + varName + ' invalide : ' + hostPort);
  const host = m[1], port = Number(m[2]);
  if (LOCAL_HOSTS.indexOf(host) === -1) throw new Error('[emulator-reset] ' + varName + ' non local (' + host + ') : refus.');
  return { host: host.replace(/^\[|\]$/g, ''), port };
}

function _delete(target, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: target.host, port: target.port, path, method: 'DELETE' }, (res) => {
      res.resume();
      res.on('end', () => (res.statusCode >= 200 && res.statusCode < 300) ? resolve(res.statusCode)
        : reject(new Error('[emulator-reset] DELETE ' + path + ' → HTTP ' + res.statusCode)));
    });
    req.on('error', reject);
    req.end();
  });
}

async function resetEmulators(projectId) {
  if (typeof projectId !== 'string' || !/^demo-[a-z0-9-]+$/.test(projectId)) {
    throw new Error('[emulator-reset] projet « ' + projectId + ' » refusé : seuls les projets demo-* sont autorisés.');
  }
  const fs = _parseLocal(process.env.FIRESTORE_EMULATOR_HOST, 'FIRESTORE_EMULATOR_HOST');
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const au = authHost ? _parseLocal(authHost, 'FIREBASE_AUTH_EMULATOR_HOST') : null;
  await _delete(fs, '/emulator/v1/projects/' + projectId + '/databases/(default)/documents');
  if (au) await _delete(au, '/emulator/v1/projects/' + projectId + '/accounts');
  return { firestore: true, auth: !!au };
}

module.exports = { resetEmulators, _parseLocal };
