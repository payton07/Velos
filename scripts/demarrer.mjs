/**
 * Démarre un service AU PREMIER PLAN.
 *
 *     node scripts/demarrer.mjs parc
 *     node scripts/demarrer.mjs locations
 *
 * <p>Avec `--agent`, l'agent OpenTelemetry est attaché à la JVM et exporte ses
 * spans vers le Collector (localhost:4317) :</p>
 *
 *     node scripts/demarrer.mjs parc --agent
 *     node scripts/demarrer.mjs locations --agent
 *
 * <p>Tout autre argument supplémentaire est transmis TEL QUEL à la JVM, avant `-jar`.
 * Cela permet, par exemple, de passer une option de démarrage supplémentaire :</p>
 *
 *     node scripts/demarrer.mjs parc -Dparc.consolidation-ms=1200
 *
 * <p>Ctrl-C pour arrêter.</p>
 */
import { spawn } from 'node:child_process';

import { SERVICES, argumentsJvm, attendrePortLibre } from './lib.mjs';

const [nom, ...reste] = process.argv.slice(2);
//  `--agent` est une option de ce script, pas de la JVM : on la retire.
const agent = reste.includes('--agent');
const jvmEnPlus = reste.filter((a) => a !== '--agent');

if (!nom || !SERVICES[nom]) {
  console.error('usage : node scripts/demarrer.mjs <parc|locations> [--agent] [arguments JVM...]');
  process.exit(2);
}

let argv;
try {
  argv = await argumentsJvm(nom, jvmEnPlus, { agent });
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const { port } = SERVICES[nom];
if (!(await attendrePortLibre(port, 5))) {
  console.error(
    `le port ${port} est deja occupe : arretez le processus qui l'utilise`,
  );
  process.exit(1);
}

console.log(
  `demarrage du service « ${nom} » sur le port ${port}` +
    `${agent ? ', avec l\'agent OpenTelemetry (Collector localhost:4317)' : ''}` +
    ' (Ctrl-C pour arreter)',
);
if (jvmEnPlus.length) {
  console.log(`arguments JVM supplementaires : ${jvmEnPlus.join(' ')}`);
}

//  `stdio: 'inherit'` permet au journal du service d'apparaître directement dans le
//  terminal, et Ctrl-C l'atteint.
const p = spawn('java', argv, { stdio: 'inherit' });
p.on('error', (e) => {
  console.error(`java introuvable : ${e.message}`);
  process.exit(1);
});
p.on('exit', (code, signal) => process.exit(signal ? 0 : code ?? 0));
