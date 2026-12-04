/**
 * Fonctions communes aux scripts du projet de démarrage.
 *
 * <p>Tout est en Node, et uniquement avec la bibliothèque standard.
 * Les scripts tournent tels quels sous Windows, macOS et Linux, 
 * sans PowerShell, sans Bash et sans WSL.</p>
 *
 * <p>RÈGLE DE PORTABILITÉ :
 * les processus sont lancés avec un TABLEAU d'arguments.</p>
 */
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Racine du projet : le dossier qui contient `scripts/`. */
export const RACINE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

/**
 * Les deux services, leur port, le JAR que Maven produit, et s'ils exportent des
 * métriques : seul le parc en exporte, sa jauge parc.velos.disponibles (bonus D3).
 */
export const SERVICES = {
  parc: {
    port: 8081,
    jar: path.join(RACINE, 'parc', 'target', 'parc.jar'),
    module: 'parc',
    metriques: true,
  },
  locations: {
    port: 8080,
    jar: path.join(RACINE, 'locations', 'target', 'locations.jar'),
    module: 'locations',
    metriques: false,
  },
};

/** Intervalle d'export des métriques du parc, en millisecondes (bonus D3). */
export const INTERVALLE_METRIQUES_MS = 5000;

/** Dossier des journaux des services (un fichier JSON par service). */
export const DOSSIER_JOURNAUX = path.join(RACINE, 'journaux');

/** Chemin absolu du fichier de journal d'un service. */
export const fichierJournal = (nom) => path.join(DOSSIER_JOURNAUX, `${nom}.log`);

export const URL_LOCATIONS = 'http://127.0.0.1:8080';
export const URL_PARC = 'http://127.0.0.1:8081';

/**
 * Prometheus du projet (bonus D4) : publié sur 9095 et sur la seule boucle locale,
 * pour ne pas gêner un autre Prometheus de la machine, qui occupe souvent 9090.
 */
export const URL_PROMETHEUS = 'http://127.0.0.1:9095';

export const existe = async (p) => fs.access(p).then(() => true, () => false);

export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Relit une source jusqu'à ce que son résultat soit stable : utile pour Jaeger, qui
 * reçoit les spans par lots (l'agent exporte toutes les 200 ms, le Collector toutes les
 * secondes). On attend `pas` ms avant chaque lecture, au plus `essais` fois, et on
 * s'arrête dès que `pret` accepte le résultat et que les `stables` dernières lectures
 * ont la même taille. Par défaut, trois lectures égales de suite, soit une seconde sans
 * changement : avec deux, un service dont les spans arrivent dans un lot plus tardif
 * (le parc, juste après son démarrage) pouvait être lu avant d'être complet. Une erreur
 * de `lire` remonte à l'appelant.
 *
 * @param lire fonction asynchrone qui rend une liste (les spans lus)
 * @param attendre la fonction d'attente, remplaçable dans un test
 * @return le dernier résultat lu, stable ou non
 */
export async function attendreStabilite(lire, {
  pas = 500, essais = 20, stables = 3, pret = () => true, attendre = dormir,
} = {}) {
  let resultat = [];
  let precedent = -1;
  let egales = 0;
  for (let essai = 0; essai < essais; essai += 1) {
    await attendre(pas);
    resultat = await lire();
    egales = resultat.length === precedent ? egales + 1 : 1;
    precedent = resultat.length;
    if (pret(resultat) && egales >= stables) break;
  }
  return resultat;
}

/** Teste si quelque chose écoute sur un port local. */
export function portOccupe(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    const fin = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(700);
    s.once('connect', () => fin(true));
    s.once('timeout', () => fin(false));
    s.once('error', () => fin(false));
  });
}

/** Attend que le port soit réellement libre avant de démarrer une JVM. */
export async function attendrePortLibre(port, secondes = 30) {
  for (let i = 0; i < secondes * 2; i += 1) {
    if (!(await portOccupe(port))) return true;
    await dormir(500);
  }
  return false;
}

/** Attend que le port réponde. */
export async function attendrePortOuvert(port, secondes = 60) {
  for (let i = 0; i < secondes * 2; i += 1) {
    await dormir(500);
    if (await portOccupe(port)) return true;
  }
  return false;
}

/** Agent Java OpenTelemetry, téléchargé à la racine par resources/telecharger-agent.mjs. */
export const AGENT = path.join(RACINE, 'opentelemetry-javaagent.jar');

/**
 * Options de la JVM qui attachent l'agent OpenTelemetry à un service (étape B1).
 *
 * <p>Fonction pure : elle ne vérifie pas que l'agent existe, c'est le rôle
 * d'`argumentsJvm`.</p>
 *
 * @param nom le nom du service, qui devient son nom dans Jaeger
 */
export function optionsAgent(nom) {
  return [
    `-javaagent:${AGENT}`,
    //  Un nom par service : c'est sous ce nom que Jaeger range les spans.
    `-Dotel.service.name=${nom}`,
    //  On exporte vers le Collector, jamais directement vers Jaeger.
    //  Le protocole est écrit explicitement : l'agent 2.x exporte par défaut
    //  en http/protobuf vers le port 4318, que le Collector réserve au navigateur.
    '-Dotel.exporter.otlp.endpoint=http://localhost:4317',
    '-Dotel.exporter.otlp.protocol=grpc',
    //  Les journaux sont déjà écrits en fichiers JSON (A2) : l'agent ne les
    //  exporte pas. Les métriques ne partent que du parc (bonus D3).
    ...optionsMetriques(nom),
    '-Dotel.logs.exporter=none',
    //  Le processeur de lots de l'agent envoie toutes les 5 s par défaut.
    //  À 200 ms, une trace apparaît dans Jaeger en une demi-seconde environ.
    '-Dotel.bsp.schedule.delay=200',
    //  Même masquage qu'en A3 : si un de ces paramètres arrive dans une URL,
    //  sa valeur est remplacée par REDACTED dans les attributs du span.
    '-Dotel.instrumentation.sanitization.url.experimental.sensitive-query-parameters=motDePasse,courriel',
    //  Sans cette option, la ressource de chaque span recopie la ligne de
    //  commande entière de la JVM, le chemin de l'exécutable java (qui contient
    //  le dossier du compte) et le nom de la machine. Rien de cela ne sert à
    //  répondre aux questions d'exploitation : on ne l'envoie pas.
    '-Dotel.resource.disabled.keys=process.command_args,process.command_line,process.executable.path,host.name',
  ];
}

/**
 * Options de l'agent pour les métriques (bonus D3).
 *
 * <p>Le parc exporte en OTLP, par le même point d'entrée que ses spans, toutes les
 * INTERVALLE_METRIQUES_MS. On coupe les métriques de la JVM (mémoire, ramasse-miettes,
 * fils d'exécution...), qu'aucune question ne demande, et les exemplaires, qui
 * joindraient à un point le TraceId d'une requête. Les métriques HTTP et de la base que
 * l'agent produit encore sont jetées par le Collector, qui ne laisse passer que la
 * jauge. Le service des locations n'exporte aucune métrique.</p>
 */
function optionsMetriques(nom) {
  if (!SERVICES[nom]?.metriques) return ['-Dotel.metrics.exporter=none'];
  return [
    '-Dotel.metrics.exporter=otlp',
    `-Dotel.metric.export.interval=${INTERVALLE_METRIQUES_MS}`,
    '-Dotel.instrumentation.runtime-telemetry.enabled=false',
    '-Dotel.metrics.exemplar.filter=always_off',
  ];
}

/**
 * Construit la ligne de commande de la JVM d'un service.
 *
 * <p>`jvmEnPlus` est recopié TEL QUEL avant `-jar`.
 * Tout argument supplémentaire donné sur la ligne de commande passe par là.</p>
 *
 * <p>Avec `{ agent: true }`, les options de l'agent sont insérées après le
 * fichier de journal et avant `jvmEnPlus` : un argument supplémentaire peut
 * donc les remplacer. Sans agent, la ligne est exactement celle d'avant B1.</p>
 */
export async function argumentsJvm(nom, jvmEnPlus = [], { agent = false } = {}) {
  const service = SERVICES[nom];
  if (!service) {
    throw new Error(`service inconnu : ${nom} (parc ou locations)`);
  }
  if (!(await existe(service.jar))) {
    throw new Error(
      `jar absent : construisez le service.\n` +
        `    mvn -f ${service.module}/pom.xml clean package`,
    );
  }
  if (agent && !(await existe(AGENT))) {
    throw new Error(
      `agent OpenTelemetry absent (${AGENT}) : téléchargez-le depuis la racine :\n` +
        '    node resources/telecharger-agent.mjs',
    );
  }
  //  UTF-8 de bout en bout, sinon la JVM écrit en Cp1252 sous Windows.
  //  Le fichier de journal a un chemin ABSOLU, sous la racine : il ne dépend
  //  donc pas du répertoire d'où l'on lance la commande. Il est placé avant
  //  `jvmEnPlus`, pour qu'un argument supplémentaire puisse le remplacer.
  return [
    '-Dfile.encoding=UTF-8',
    '-Dsun.stdout.encoding=UTF-8',
    '-Dsun.stderr.encoding=UTF-8',
    `-Dlogging.file.name=${fichierJournal(nom)}`,
    ...(agent ? optionsAgent(nom) : []),
    ...jvmEnPlus,
    '-jar',
    service.jar,
  ];
}

/** Appelle une route et rend le statut et le corps. */
export async function appeler(url, { methode = 'GET', corps } = {}) {
  const reponse = await fetch(url, {
    method: methode,
    headers: corps ? { 'Content-Type': 'application/json' } : undefined,
    body: corps ? JSON.stringify(corps) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const texte = await reponse.text();
  let json = null;
  try {
    json = texte ? JSON.parse(texte) : null;
  } catch {
    json = null;
  }
  return { statut: reponse.status, corps: json, texte };
}
