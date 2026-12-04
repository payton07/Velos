/**
 * Tests de la chaîne d'observabilité (étapes B1 et B3) : observabilite/docker-compose.yml
 * et observabilite/otel-collector-config.yaml ; observabilite/prometheus.yml depuis le
 * bonus D4.
 *
 * <p>On lit les deux fichiers comme du texte, sans bibliothèque YAML : les
 * commentaires sont retirés, puis on descend dans les clés par l'indentation.
 * Cela suffit pour ces deux fichiers, écrits en YAML par blocs.</p>
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { RACINE } from '../lib.mjs';

const DOSSIER = path.join(RACINE, 'observabilite');

/** Lignes utiles d'un fichier YAML : commentaires et lignes vides retirés. */
async function lignesUtiles(fichier) {
  const texte = await fs.readFile(path.join(DOSSIER, fichier), 'utf8');
  return texte
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|\s)#.*$/, '').replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '');
}

const indentation = (l) => l.length - l.trimStart().length;

/**
 * Le contenu d'une clé (les lignes plus indentées qui la suivent), en
 * descendant le chemin donné. Rend null si une clé du chemin manque.
 */
function bloc(lignes, ...chemin) {
  let courant = lignes;
  for (const cle of chemin) {
    const i = courant.findIndex((l) => l.trim() === `${cle}:` || l.trim().startsWith(`${cle}: `));
    if (i === -1) return null;
    const niveau = indentation(courant[i]);
    const fin = courant.findIndex((l, j) => j > i && indentation(l) <= niveau);
    courant = courant.slice(i, fin === -1 ? undefined : fin);
    //  La première ligne est la clé elle-même ; on la garde pour lire une valeur en ligne.
  }
  return courant;
}

/** Valeur écrite sur la ligne de la clé : `cle: valeur`. */
const valeurEnLigne = (blocCle) => blocCle?.[0].trim().replace(/^[^:]+:\s*/, '').replace(/^"|"$/g, '') ?? null;

/** Éléments d'une liste, en ligne `[a, b]` ou en tirets. */
function liste(blocCle) {
  if (!blocCle) return [];
  const enLigne = valeurEnLigne(blocCle);
  if (enLigne && enLigne.startsWith('[')) {
    return enLigne.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
  }
  return blocCle.slice(1)
    .filter((l) => l.trim().startsWith('- '))
    .map((l) => l.trim().slice(2).trim().replace(/^["']|["']$/g, ''));
}

/** Clés directes d'un bloc (celles du premier niveau sous la clé). */
function sousCles(blocCle) {
  if (!blocCle || blocCle.length < 2) return [];
  const niveau = indentation(blocCle[1]);
  return blocCle.slice(1)
    .filter((l) => indentation(l) === niveau && /^\s*[\w./-]+:/.test(l))
    .map((l) => l.trim().replace(/:.*$/, ''));
}

const COMPOSE = await lignesUtiles('docker-compose.yml');
const COLLECTOR = await lignesUtiles('otel-collector-config.yaml');
const PROMETHEUS = await lignesUtiles('prometheus.yml');
const sansGuillemets = (x) => x.replace(/^["']|["']$/g, '');

test('compose : trois services, le Collector, Jaeger et Prometheus (D4)', () => {
  assert.deepEqual(sousCles(bloc(COMPOSE, 'services')).sort(), ['collector', 'jaeger', 'prometheus']);
});

test('compose : images épinglées aux versions du sujet, jamais latest', () => {
  const images = COMPOSE.filter((l) => /^\s*image:/.test(l)).map((l) => l.trim().slice('image:'.length).trim());
  assert.equal(images.length, 3);
  for (const image of images) {
    //  Prometheus écrit ses versions avec un v devant (v3.5.0).
    assert.match(image, /:v?\d+\.\d+\.\d+$/, `${image} doit porter une version x.y.z`);
    assert.ok(!/latest/.test(image));
  }
  assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', 'collector', 'image')), 'otel/opentelemetry-collector-contrib:0.162.0');
  assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', 'jaeger', 'image')), 'jaegertracing/jaeger:2.22.0');
  assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', 'prometheus', 'image')), 'prom/prometheus:v3.5.0');
});

test('compose : chaque conteneur porte le préfixe velos- (D4)', () => {
  for (const service of sousCles(bloc(COMPOSE, 'services'))) {
    assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', service, 'container_name')), `velos-${service}`);
  }
});

test('compose : le Collector publie 4317 (JVM) et 4318 (navigateur), Jaeger seulement 16686', () => {
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'collector', 'ports')), ['4317:4317', '4318:4318']);
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'jaeger', 'ports')), ['16686:16686']);
});

test('compose : le Collector expose 8889 au réseau du projet, sans le publier sur l\'hôte (D4)', () => {
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'collector', 'expose')).map(sansGuillemets), ['8889']);
  const publies = liste(bloc(COMPOSE, 'services', 'collector', 'ports')).join(' ');
  assert.ok(!publies.includes('8889'));
});

test('compose : Prometheus ne publie que 127.0.0.1:9095, et aucun service ne prend 9090 sur l\'hôte (D4)', () => {
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'prometheus', 'ports')).map(sansGuillemets), ['127.0.0.1:9095:9090']);
  for (const service of sousCles(bloc(COMPOSE, 'services'))) {
    for (const port of liste(bloc(COMPOSE, 'services', service, 'ports')).map(sansGuillemets)) {
      //  Le port de l'hôte est l'avant-dernier champ : 9090 peut être pris par un autre Prometheus.
      assert.notEqual(port.split(':').at(-2), '9090', `${service} publie ${port}`);
    }
  }
});

test('compose : Prometheus lit prometheus.yml en lecture seule, stocke en mémoire, et démarre après le Collector (D4)', () => {
  const prometheus = bloc(COMPOSE, 'services', 'prometheus');
  assert.deepEqual(liste(bloc(prometheus, 'command')).map(sansGuillemets),
    ['--config.file=/etc/prometheus/prometheus.yml', '--storage.tsdb.path=/prometheus']);
  assert.deepEqual(liste(bloc(prometheus, 'volumes')), ['./prometheus.yml:/etc/prometheus/prometheus.yml:ro']);
  //  Un tmpfs que l'utilisateur nobody (65534) de l'image peut écrire ; aucun volume sur l'hôte.
  assert.deepEqual(liste(bloc(prometheus, 'tmpfs')), ['/prometheus:uid=65534,gid=65534,mode=0700']);
  assert.deepEqual(liste(bloc(prometheus, 'depends_on')), ['collector']);
});

test("compose : aucun port OTLP de Jaeger n'est publié sur l'hôte", () => {
  const publies = liste(bloc(COMPOSE, 'services', 'jaeger', 'ports')).join(' ');
  for (const port of ['4317', '4318', '14250', '14268']) {
    assert.ok(!publies.includes(port), `Jaeger ne doit pas publier ${port}`);
  }
});

test('Collector : récepteur otlp en gRPC sur 4317', () => {
  const grpc = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'grpc');
  assert.ok(grpc, 'receivers.otlp.protocols.grpc doit exister');
  assert.equal(valeurEnLigne(bloc(grpc, 'endpoint')), '0.0.0.0:4317');
});

test('Collector : deux protocoles, gRPC pour les JVM et HTTP pour le navigateur', () => {
  assert.deepEqual(sousCles(bloc(COLLECTOR, 'receivers', 'otlp', 'protocols')).sort(), ['grpc', 'http']);
});

test('Collector : récepteur otlp en HTTP sur 4318', () => {
  const http = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'http');
  assert.ok(http, 'receivers.otlp.protocols.http doit exister');
  assert.equal(valeurEnLigne(bloc(http, 'endpoint')), '0.0.0.0:4318');
});

test("Collector : le CORS du récepteur HTTP n'admet que l'origine du frontal, jamais *", () => {
  const cors = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'http', 'cors');
  assert.ok(cors, 'receivers.otlp.protocols.http.cors doit exister');
  const origines = liste(bloc(cors, 'allowed_origins'));
  assert.deepEqual(origines, ['http://localhost:4200']);
  assert.ok(!cors.join('\n').includes('*'));
});

test('Collector : le pipeline traces va de otlp à Jaeger en passant par batch', () => {
  const traces = bloc(COLLECTOR, 'service', 'pipelines', 'traces');
  assert.deepEqual(liste(bloc(traces, 'receivers')), ['otlp']);
  assert.ok(liste(bloc(traces, 'processors')).includes('batch'));
  assert.ok(liste(bloc(traces, 'exporters')).includes('otlp_grpc/jaeger'));
  //  Chaque composant cité par le pipeline doit être déclaré.
  assert.ok(sousCles(bloc(COLLECTOR, 'processors')).includes('batch'));
  for (const e of liste(bloc(traces, 'exporters'))) {
    assert.ok(sousCles(bloc(COLLECTOR, 'exporters')).includes(e), `exportateur ${e} déclaré`);
  }
});

test('Collector : le processeur transform masque chemin, requête et méthode, avant batch (étape C3)', () => {
  const traces = bloc(COLLECTOR, 'service', 'pipelines', 'traces');
  //  Le masquage passe en premier : batch ne regroupe que des spans déjà nettoyés.
  assert.deepEqual(liste(bloc(traces, 'processors')), ['transform/confidentialite', 'batch']);
  assert.ok(sousCles(bloc(COLLECTOR, 'processors')).includes('transform/confidentialite'));
  //  Le masquage des spans ne vit que dans le pipeline traces ; les métriques n'ont que
  //  la réduction de leur ressource (D4).
  assert.deepEqual(liste(bloc(COLLECTOR, 'service', 'pipelines', 'metrics', 'processors'))
    .filter((p) => p.startsWith('transform')), ['transform/ressource_metriques']);
  const transform = bloc(COLLECTOR, 'processors', 'transform/confidentialite');
  assert.equal(valeurEnLigne(bloc(transform, 'error_mode')), 'ignore');
  const texte = transform.join('\n');
  assert.match(texte, /context: span/);
  for (const attribut of ['url.path', 'url.query', 'http.request.method_original']) {
    assert.ok(texte.includes(`set(span.attributes["${attribut}"], "REDACTED")`), `${attribut} masqué`);
  }
  //  Les mêmes routes que les deux filtres FiltreUrlTelemetrie, ancrées.
  const routes = '^(/stations(/ST-[A-Z]{2,20}(/(retrait|depot|indice-rotation))?)?'
    + '|/locations(/L-[0-9]{4,9}(/(restitution|rapport))?)?)$';
  assert.ok(texte.includes(`not IsMatch(span.attributes["url.path"], "${routes}")`));
});

test('Collector : les routes gardées dans url.path sont exactement celles des services', () => {
  const routes = new RegExp('^(/stations(/ST-[A-Z]{2,20}(/(retrait|depot|indice-rotation))?)?'
    + '|/locations(/L-[0-9]{4,9}(/(restitution|rapport))?)?)$');
  for (const garde of ['/stations', '/stations/ST-COMEDIE', '/stations/ST-GARE/retrait',
    '/stations/ST-ARCEAUX/depot', '/stations/ST-MOSSON/indice-rotation', '/locations',
    '/locations/L-0001', '/locations/L-0001/restitution', '/locations/L-10000/rapport']) {
    assert.ok(routes.test(garde), garde);
  }
  for (const masque of ['/stations/Zx9!Vole-Tandem/retrait', '/stations/Zx9!Vole-Tandem%2F/retrait',
    '/locations/a/../Zx9!Vole-Tandem', '/locations/L-0001%5C', '/stations/camille.rey%40etu.umontpellier.fr',
    '/stations/st-gare', '/locations/L-0001/rapport/en-plus', '/']) {
    assert.ok(!routes.test(masque), masque);
  }
});

/** L'expression écrite dans la configuration pour un attribut donné, ou null. */
function expressionDe(attribut) {
  const texte = bloc(COLLECTOR, 'processors', 'transform/confidentialite').join('\n');
  const m = new RegExp(`not IsMatch\\(span\\.attributes\\["${attribut.replace(/\./g, '\\.')}"\\], "([^"]+)"\\)`).exec(texte);
  return m ? new RegExp(m[1]) : null;
}

test('Collector : les en-têtes recopiés par l\'agent sont retirés ou masqués (étape C3)', () => {
  const texte = bloc(COLLECTOR, 'processors', 'transform/confidentialite').join('\n');
  //  User-Agent : retiré entier.
  assert.ok(texte.includes('delete_key(span.attributes, "user_agent.original")'));
  for (const attribut of ['server.address', 'client.address', 'network.peer.address']) {
    assert.ok(texte.includes(`set(span.attributes["${attribut}"], "REDACTED")`), `${attribut} masqué`);
    assert.ok(expressionDe(attribut), `${attribut} : expression ancrée trouvée`);
  }
});

test('Collector : Host ne garde que localhost, 127.0.0.1 ou ::1', () => {
  const garde = expressionDe('server.address');
  for (const v of ['localhost', '127.0.0.1', '::1']) assert.ok(garde.test(v), v);
  for (const v of ['Zx9!Vole-Tandem', 'camille.rey@etu.umontpellier.fr', 'localhost.exemple.fr',
    '127.0.0.12', 'xlocalhost', '']) {
    assert.ok(!garde.test(v), v);
  }
});

test('Collector : une adresse de client ne passe que si elle a la forme d\'une IP', () => {
  for (const attribut of ['client.address', 'network.peer.address']) {
    const garde = expressionDe(attribut);
    for (const v of ['127.0.0.1', '192.168.1.20', '::1', '0:0:0:0:0:0:0:1', 'fe80::1']) {
      assert.ok(garde.test(v), `${attribut} ${v}`);
    }
    for (const v of ['Zx9!Vole-Tandem', 'camille.rey@etu.umontpellier.fr', 'unknown',
      '127.0.0.1, Zx9', '1.2.3', '']) {
      assert.ok(!garde.test(v), `${attribut} ${v}`);
    }
  }
});

test("Collector : l'export vers Jaeger passe par le réseau interne, jamais par localhost", () => {
  assert.equal(valeurEnLigne(bloc(COLLECTOR, 'exporters', 'otlp_grpc/jaeger', 'endpoint')), 'jaeger:4317');
  const exportateurs = bloc(COLLECTOR, 'exporters').join('\n');
  assert.ok(!/localhost|127\.0\.0\.1/.test(exportateurs));
});

//  Bonus D3 : un pipeline metrics, qui ne laisse passer que la jauge du parc.

test('Collector : deux pipelines exactement, traces et metrics, aucun pour les journaux (D3)', () => {
  assert.deepEqual(sousCles(bloc(COLLECTOR, 'service', 'pipelines')).sort(), ['metrics', 'traces']);
});

test('Collector : le pipeline metrics va de otlp au debug et à Prometheus, la liste blanche avant batch (D3, D4)', () => {
  const metrics = bloc(COLLECTOR, 'service', 'pipelines', 'metrics');
  assert.deepEqual(liste(bloc(metrics, 'receivers')), ['otlp']);
  assert.deepEqual(liste(bloc(metrics, 'processors')), ['filter/metriques', 'transform/ressource_metriques', 'batch']);
  assert.deepEqual(liste(bloc(metrics, 'exporters')), ['prometheus', 'debug/metriques']);
  assert.ok(sousCles(bloc(COLLECTOR, 'processors')).includes('filter/metriques'));
  assert.equal(valeurEnLigne(bloc(COLLECTOR, 'exporters', 'debug/metriques', 'verbosity')), 'detailed');
  //  Ni masquage de spans, ni Jaeger : Jaeger ne stocke pas de métriques.
  assert.ok(!metrics.join('\n').includes('transform/confidentialite'));
  assert.ok(!metrics.join('\n').includes('jaeger'));
});

/** Les deux conditions du filtre, dans l'ordre : nom de la métrique, puis point. */
function conditionsDuFiltre() {
  const filtre = bloc(COLLECTOR, 'processors', 'filter/metriques');
  return {
    filtre,
    metrique: liste(bloc(filtre, 'metrics', 'metric')),
    point: liste(bloc(filtre, 'metrics', 'datapoint')),
  };
}

test('Collector : le filtre ne garde que la jauge, du service parc, de notre portée, et refuse le lot sur une erreur (D3)', () => {
  const { filtre, metrique } = conditionsDuFiltre();
  assert.equal(valeurEnLigne(bloc(filtre, 'error_mode')), 'propagate');
  //  Le filtre jette ce qui remplit une condition : un autre nom, un autre service, une autre portée.
  assert.deepEqual(metrique, [
    'metric.name != "parc.velos.disponibles"',
    'resource.attributes["service.name"] != "parc"',
    'instrumentation_scope.name != "hai913i.tp3.parc"',
  ]);
  //  Aucune autre famille de signaux dans ce filtre.
  assert.deepEqual(sousCles(filtre).sort(), ['error_mode', 'metrics']);
});

/** La liste exacte des codes que garde le filtre, lue dans la condition sur parc.station. */
function codesGardes() {
  const { point } = conditionsDuFiltre();
  const conditions = point.filter((c) => c.includes('parc.station'));
  assert.equal(conditions.length, 1);
  const m = /^not IsMatch\(datapoint\.attributes\["parc\.station"\], "([^"]+)"\)$/.exec(conditions[0]);
  assert.ok(m, `condition inattendue : ${conditions[0]}`);
  return new RegExp(m[1]);
}

test('Collector : un point ne passe qu\'avec exactement un attribut, parc.station (D3)', () => {
  const { point } = conditionsDuFiltre();
  assert.equal(point.length, 2);
  assert.equal(point[0], 'Len(datapoint.attributes) != 1');
});

test('Collector : parc.station ne passe que pour les six codes du parc, écrits en toutes lettres (D3)', () => {
  const garde = codesGardes();
  assert.equal(garde.source, '^(ST-ARCEAUX|ST-COMEDIE|ST-GARE|ST-MOSSON|ST-PEYROU|ST-TRIOLET)$');
  for (const v of ['ST-ARCEAUX', 'ST-COMEDIE', 'ST-GARE', 'ST-MOSSON', 'ST-PEYROU', 'ST-TRIOLET']) {
    assert.ok(garde.test(v), v);
  }
  for (const v of ['ST-FAUSSE', 'ST-AILLEURS', 'inconnue', 'ST-ZX9!VOLE', 'st-gare', 'ST-GARES', 'ST-GARE ',
    'Zx9!Vole-Tandem', '']) {
    assert.ok(!garde.test(v), v);
  }
});

//  Bonus D4 : le Collector expose la jauge, Prometheus vient la lire.

test('Collector : l\'exportateur prometheus écoute sur 0.0.0.0:8889, oublie une série en 1 min, sans recopier la ressource (D4)', () => {
  const exportateur = bloc(COLLECTOR, 'exporters', 'prometheus');
  assert.ok(exportateur, 'exporters.prometheus doit exister');
  assert.equal(valeurEnLigne(bloc(exportateur, 'endpoint')), '0.0.0.0:8889');
  assert.equal(valeurEnLigne(bloc(exportateur, 'metric_expiration')), '1m');
  //  Les attributs de ressource restent dans target_info, pas sur chaque série.
  assert.equal(bloc(exportateur, 'resource_to_telemetry_conversion'), null);
  assert.deepEqual(sousCles(exportateur).sort(), ['endpoint', 'metric_expiration']);
  //  Seul le pipeline metrics, après la liste blanche, l'alimente.
  assert.ok(!liste(bloc(COLLECTOR, 'service', 'pipelines', 'traces', 'exporters')).includes('prometheus'));
});

/** Les clés de ressource que l'agent du parc émet, relevées dans target_info de Prometheus. */
const CLES_RESSOURCE_PARC = ['service.name', 'service.instance.id', 'service.version', 'host.arch', 'os.description',
  'os.type', 'os.version', 'process.pid', 'process.runtime.description', 'process.runtime.name',
  'process.runtime.version', 'telemetry.distro.name', 'telemetry.distro.version', 'telemetry.sdk.language',
  'telemetry.sdk.name', 'telemetry.sdk.version'];

test('Collector : la ressource des métriques est réduite aux clés de l\'agent du parc, après la liste blanche et avant batch (D4)', () => {
  const processeurs = liste(bloc(COLLECTOR, 'service', 'pipelines', 'metrics', 'processors'));
  assert.ok(processeurs.indexOf('filter/metriques') < processeurs.indexOf('transform/ressource_metriques'));
  assert.ok(processeurs.indexOf('transform/ressource_metriques') < processeurs.indexOf('batch'));
  const transform = bloc(COLLECTOR, 'processors', 'transform/ressource_metriques');
  assert.ok(transform, 'processors.transform/ressource_metriques doit exister');
  assert.equal(valeurEnLigne(bloc(transform, 'error_mode')), 'propagate');
  assert.deepEqual(sousCles(transform).sort(), ['error_mode', 'metric_statements']);
  const texte = transform.join('\n');
  assert.match(texte, /- context: resource$/m);
  //  Les instructions sont les éléments entre apostrophes de la liste statements.
  const instructions = transform.map((l) => l.trim()).filter((l) => l.startsWith("- '"))
    .map((l) => l.slice(2).replace(/^'|'$/g, ''));
  assert.equal(instructions.length, 1);
  const m = /^keep_keys\(resource\.attributes, \[(.*)\]\)$/.exec(instructions[0]);
  assert.ok(m, `instruction inattendue : ${instructions[0]}`);
  //  La liste exacte : une clé en plus deviendrait une étiquette de target_info.
  assert.deepEqual(m[1].split(',').map((c) => c.trim().replace(/^"|"$/g, '')), CLES_RESSOURCE_PARC);
  //  Jamais ce que l'agent retire (otel.resource.disabled.keys).
  for (const cle of ['host.name', 'process.command_line', 'process.command_args', 'process.executable.path']) {
    assert.ok(!CLES_RESSOURCE_PARC.includes(cle), cle);
  }
});

test('prometheus.yml : un seul job, collector:8889, honor_labels, toutes les 5 s (D4)', () => {
  assert.equal(valeurEnLigne(bloc(PROMETHEUS, 'global', 'scrape_interval')), '5s');
  const jobs = PROMETHEUS.filter((l) => /^\s*- job_name:/.test(l)).map((l) => l.trim().replace(/^- job_name:\s*/, ''));
  assert.deepEqual(jobs, ['collector']);
  const texte = PROMETHEUS.join('\n');
  assert.match(texte, /^\s+honor_labels: true$/m);
  const cibles = PROMETHEUS.filter((l) => /^\s*- [\w.-]+:\d+$/.test(l)).map((l) => l.trim().slice(2));
  assert.deepEqual(cibles, ['collector:8889']);
  //  Un intervalle propre au job remplacerait celui de global.
  assert.ok(!/^\s+scrape_interval:/m.test(texte.split('scrape_configs:')[1]));
  //  La cible, le port exposé par le compose et celui de l'exportateur sont le même.
  const port = valeurEnLigne(bloc(COLLECTOR, 'exporters', 'prometheus', 'endpoint')).split(':').at(-1);
  assert.equal(cibles[0], `collector:${port}`);
});

//  Bonus D2 : le mode de comparaison, un fragment de configuration et une surcharge du
//  compose, donnés en plus des deux fichiers de base, qui ne changent pas.
const FRAGMENT = await lignesUtiles('otel-collector-comparaison.yaml');
const SURCHARGE = await lignesUtiles('docker-compose.comparaison.yml');

test('comparaison : le pipeline traces/avant reçoit de otlp, filtre, et exporte vers le script, sans transform (D2)', () => {
  //  Le fragment ajoute un pipeline et ne redéfinit pas celui de la base.
  assert.deepEqual(sousCles(bloc(FRAGMENT, 'service', 'pipelines')), ['traces/avant']);
  const avant = bloc(FRAGMENT, 'service', 'pipelines', 'traces/avant');
  assert.deepEqual(liste(bloc(avant, 'receivers')), ['otlp']);
  assert.deepEqual(liste(bloc(avant, 'processors')), ['filter/comparaison']);
  assert.deepEqual(liste(bloc(avant, 'exporters')), ['otlp_http/avant']);
  //  L'avant doit rester brut : ni le masquage, ni un export vers Jaeger.
  assert.ok(!FRAGMENT.join('\n').includes('transform'));
  assert.deepEqual(sousCles(bloc(FRAGMENT, 'exporters')), ['otlp_http/avant']);
  assert.deepEqual(sousCles(bloc(FRAGMENT, 'processors')), ['filter/comparaison']);
  //  Le récepteur est celui de la base : le fragment n'en déclare pas.
  assert.ok(!FRAGMENT.some((l) => /^receivers:/.test(l)));
});

test('comparaison : le filtre ne laisse passer que les traces du script, et refuse le lot sur une erreur (D2)', async () => {
  const { PREFIXE_COMPARAISON } = await import('../comparer-collector.mjs');
  const filtre = bloc(FRAGMENT, 'processors', 'filter/comparaison');
  assert.equal(valeurEnLigne(bloc(filtre, 'error_mode')), 'propagate');
  //  Le filtre jette ce qui remplit la condition : tout TraceId sans le préfixe.
  assert.deepEqual(liste(bloc(filtre, 'traces', 'span')),
    [`not IsMatch(span.trace_id.string, "^${PREFIXE_COMPARAISON}")`]);
});

test('comparaison : l\'export va au récepteur du script, en JSON, sans compression ni nouvelle tentative (D2)', async () => {
  const { PORT_ECOUTE } = await import('../comparer-collector.mjs');
  const exportateur = bloc(FRAGMENT, 'exporters', 'otlp_http/avant');
  assert.equal(valeurEnLigne(bloc(exportateur, 'endpoint')), `http://host.docker.internal:${PORT_ECOUTE}`);
  assert.equal(valeurEnLigne(bloc(exportateur, 'encoding')), 'json');
  assert.equal(valeurEnLigne(bloc(exportateur, 'compression')), 'none');
  assert.equal(valeurEnLigne(bloc(exportateur, 'retry_on_failure', 'enabled')), 'false');
});

test('comparaison : la surcharge ne touche que le Collector, même image, même nom, mêmes ports (D2)', () => {
  assert.deepEqual(sousCles(bloc(SURCHARGE, 'services')), ['collector']);
  const collector = bloc(SURCHARGE, 'services', 'collector');
  assert.equal(valeurEnLigne(bloc(collector, 'image')), valeurEnLigne(bloc(COMPOSE, 'services', 'collector', 'image')));
  assert.equal(valeurEnLigne(bloc(collector, 'container_name')), valeurEnLigne(bloc(COMPOSE, 'services', 'collector', 'container_name')));
  assert.deepEqual(liste(bloc(collector, 'command')).map(sansGuillemets),
    ['--config=/etc/otel/config.yaml', '--config=/etc/otel/comparaison.yaml']);
  assert.deepEqual(liste(bloc(collector, 'volumes')), ['./otel-collector-comparaison.yaml:/etc/otel/comparaison.yaml:ro']);
  assert.deepEqual(liste(bloc(collector, 'extra_hosts')), ['host.docker.internal:host-gateway']);
  assert.equal(bloc(collector, 'ports'), null);
  //  La base garde une seule configuration : le mode normal ne connaît pas le fragment.
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'collector', 'command')).map(sansGuillemets), ['--config=/etc/otel/config.yaml']);
});
