/**
 * Tests de scripts/observer-disponibilites.mjs (bonus D3).
 *
 * <p>Les extraits sont de vraies sorties de l'exportateur debug/metriques du Collector
 * (verbosity: detailed), copiées de `docker logs velos-collector` : deux exports avec le
 * filtre, au départ puis ST-MOSSON vidée, et un extrait d'export sans le filtre, où la jauge est
 * entourée des métriques que l'agent produit de lui-même.</p>
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  JAUGE, PORTEE, SERVICE, STATION_VIDEE, TENUE_MS, codeDeSortie, comparerJaugeEtApi, formaterLecture, pointsDepuisDebug,
} from '../observer-disponibilites.mjs';
import { INTERVALLE_METRIQUES_MS } from '../lib.mjs';

/** Un export réel, le filtre en place : les six points au départ. */
const EXPORT_DEPART = `2026-12-04T20:20:11.863Z	info	Metrics	{"resource": {"service.instance.id": "538b8717-e99f-457a-803a-74a8b5ace225", "service.name": "otelcol-contrib", "service.version": "0.162.0"}, "otelcol.component.id": "debug/metriques", "otelcol.component.kind": "exporter", "otelcol.signal": "metrics", "resource metrics": 1, "metrics": 1, "data points": 6}
2026-12-04T20:20:11.863Z	info	ResourceMetrics #0
Resource SchemaURL: https://opentelemetry.io/schemas/1.24.0
Resource attributes:
     -> host.arch: Str(aarch64)
     -> os.description: Str(Mac OS X 27.2)
     -> os.type: Str(darwin)
     -> os.version: Str(27.2)
     -> process.pid: Int(89897)
     -> process.runtime.description: Str(Eclipse Adoptium OpenJDK 64-Bit Server VM 21.0.5+11-LTS)
     -> process.runtime.name: Str(OpenJDK Runtime Environment)
     -> process.runtime.version: Str(21.0.5+11-LTS)
     -> service.instance.id: Str(fcfc9d69-beea-46a9-93e6-03b810670124)
     -> service.name: Str(parc)
     -> service.version: Str(1.0.0)
     -> telemetry.distro.name: Str(opentelemetry-java-instrumentation)
     -> telemetry.distro.version: Str(2.32.0)
     -> telemetry.sdk.language: Str(java)
     -> telemetry.sdk.name: Str(opentelemetry)
     -> telemetry.sdk.version: Str(1.66.0)
ScopeMetrics #0
ScopeMetrics SchemaURL: 
InstrumentationScope hai913i.tp3.parc 1.0.0
Metric #0
Descriptor:
     -> Name: parc.velos.disponibles
     -> Description: Vélos retirables à la station, à cet instant
     -> Unit: {velo}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> parc.station: Str(ST-GARE)
StartTimestamp: 2026-12-04 20:19:32.729256 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 0
NumberDataPoints #1
Data point attributes:
     -> parc.station: Str(ST-MOSSON)
StartTimestamp: 2026-12-04 20:19:32.730446 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 3
NumberDataPoints #2
Data point attributes:
     -> parc.station: Str(ST-PEYROU)
StartTimestamp: 2026-12-04 20:19:32.731497 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 5
NumberDataPoints #3
Data point attributes:
     -> parc.station: Str(ST-COMEDIE)
StartTimestamp: 2026-12-04 20:19:32.727803 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 6
NumberDataPoints #4
Data point attributes:
     -> parc.station: Str(ST-TRIOLET)
StartTimestamp: 2026-12-04 20:19:32.732796 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 2
NumberDataPoints #5
Data point attributes:
     -> parc.station: Str(ST-ARCEAUX)
StartTimestamp: 2026-12-04 20:19:32.723229 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 5
	{"resource": {"service.instance.id": "538b8717-e99f-457a-803a-74a8b5ace225", "service.name": "otelcol-contrib", "service.version": "0.162.0"}, "otelcol.component.id": "debug/metriques", "otelcol.component.kind": "exporter", "otelcol.signal": "metrics"}`;

/** Un export réel, le filtre en place, ST-MOSSON vidée par trois ouvertures. */
const EXPORT_VIDEE = `2026-12-04T20:21:50.963Z	info	Metrics	{"resource": {"service.instance.id": "538b8717-e99f-457a-803a-74a8b5ace225", "service.name": "otelcol-contrib", "service.version": "0.162.0"}, "otelcol.component.id": "debug/metriques", "otelcol.component.kind": "exporter", "otelcol.signal": "metrics", "resource metrics": 1, "metrics": 1, "data points": 6}
2026-12-04T20:21:50.963Z	info	ResourceMetrics #0
Resource SchemaURL: https://opentelemetry.io/schemas/1.24.0
Resource attributes:
     -> host.arch: Str(aarch64)
     -> os.description: Str(Mac OS X 27.2)
     -> os.type: Str(darwin)
     -> os.version: Str(27.2)
     -> process.pid: Int(89897)
     -> process.runtime.description: Str(Eclipse Adoptium OpenJDK 64-Bit Server VM 21.0.5+11-LTS)
     -> process.runtime.name: Str(OpenJDK Runtime Environment)
     -> process.runtime.version: Str(21.0.5+11-LTS)
     -> service.instance.id: Str(fcfc9d69-beea-46a9-93e6-03b810670124)
     -> service.name: Str(parc)
     -> service.version: Str(1.0.0)
     -> telemetry.distro.name: Str(opentelemetry-java-instrumentation)
     -> telemetry.distro.version: Str(2.32.0)
     -> telemetry.sdk.language: Str(java)
     -> telemetry.sdk.name: Str(opentelemetry)
     -> telemetry.sdk.version: Str(1.66.0)
ScopeMetrics #0
ScopeMetrics SchemaURL: 
InstrumentationScope hai913i.tp3.parc 1.0.0
Metric #0
Descriptor:
     -> Name: parc.velos.disponibles
     -> Description: Vélos retirables à la station, à cet instant
     -> Unit: {velo}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> parc.station: Str(ST-GARE)
StartTimestamp: 2026-12-04 20:19:32.729256 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 0
NumberDataPoints #1
Data point attributes:
     -> parc.station: Str(ST-MOSSON)
StartTimestamp: 2026-12-04 20:19:32.730446 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 0
NumberDataPoints #2
Data point attributes:
     -> parc.station: Str(ST-PEYROU)
StartTimestamp: 2026-12-04 20:19:32.731497 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 5
NumberDataPoints #3
Data point attributes:
     -> parc.station: Str(ST-COMEDIE)
StartTimestamp: 2026-12-04 20:19:32.727803 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 6
NumberDataPoints #4
Data point attributes:
     -> parc.station: Str(ST-TRIOLET)
StartTimestamp: 2026-12-04 20:19:32.732796 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 2
NumberDataPoints #5
Data point attributes:
     -> parc.station: Str(ST-ARCEAUX)
StartTimestamp: 2026-12-04 20:19:32.723229 +0000 UTC
Timestamp: 2026-12-04 20:21:50.47979 +0000 UTC
Value: 5
	{"resource": {"service.instance.id": "538b8717-e99f-457a-803a-74a8b5ace225", "service.name": "otelcol-contrib", "service.version": "0.162.0"}, "otelcol.component.id": "debug/metriques", "otelcol.component.kind": "exporter", "otelcol.signal": "metrics"}`;

/** Un extrait réel d'export sans le filtre : la ressource, les métriques du pool, la jauge, puis les durées HTTP. */
const SANS_FILTRE = `2026-12-04T20:19:51.453Z	info	Metrics	{"resource": {"service.instance.id": "4eae0708-a8b9-4b2e-97b5-b7e00d8dacf8", "service.name": "otelcol-contrib", "service.version": "0.162.0"}, "otelcol.component.id": "debug/metriques", "otelcol.component.kind": "exporter", "otelcol.signal": "metrics", "resource metrics": 1, "metrics": 13, "data points": 26}
2026-12-04T20:19:51.458Z	info	ResourceMetrics #0
Resource SchemaURL: https://opentelemetry.io/schemas/1.24.0
Resource attributes:
     -> host.arch: Str(aarch64)
     -> os.description: Str(Mac OS X 27.2)
     -> os.type: Str(darwin)
     -> os.version: Str(27.2)
     -> process.pid: Int(89897)
     -> process.runtime.description: Str(Eclipse Adoptium OpenJDK 64-Bit Server VM 21.0.5+11-LTS)
     -> process.runtime.name: Str(OpenJDK Runtime Environment)
     -> process.runtime.version: Str(21.0.5+11-LTS)
     -> service.instance.id: Str(fcfc9d69-beea-46a9-93e6-03b810670124)
     -> service.name: Str(parc)
     -> service.version: Str(1.0.0)
     -> telemetry.distro.name: Str(opentelemetry-java-instrumentation)
     -> telemetry.distro.version: Str(2.32.0)
     -> telemetry.sdk.language: Str(java)
     -> telemetry.sdk.name: Str(opentelemetry)
     -> telemetry.sdk.version: Str(1.66.0)
ScopeMetrics #0
ScopeMetrics SchemaURL: https://opentelemetry.io/schemas/1.24.0
InstrumentationScope io.opentelemetry.hikaricp-3.0 2.32.0-alpha
Metric #0
Descriptor:
     -> Name: db.client.connections.idle.min
     -> Description: The minimum number of idle open connections allowed.
     -> Unit: {connections}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> pool.name: Str(parc)
StartTimestamp: 2026-12-04 20:19:30.164047 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 10
Metric #1
Descriptor:
     -> Name: db.client.connections.usage
     -> Description: The number of connections that are currently in state described by the state attribute.
     -> Unit: {connections}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> pool.name: Str(parc)
     -> state: Str(used)
StartTimestamp: 2026-12-04 20:19:30.163226 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 0
NumberDataPoints #1
Data point attributes:
     -> pool.name: Str(parc)
     -> state: Str(idle)
StartTimestamp: 2026-12-04 20:19:30.163226 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 10
ScopeMetrics #2
ScopeMetrics SchemaURL: 
InstrumentationScope hai913i.tp3.parc 1.0.0
Metric #0
Descriptor:
     -> Name: parc.velos.disponibles
     -> Description: Vélos retirables à la station, à cet instant
     -> Unit: {velo}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> parc.station: Str(ST-GARE)
StartTimestamp: 2026-12-04 20:19:32.729256 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 0
NumberDataPoints #1
Data point attributes:
     -> parc.station: Str(ST-MOSSON)
StartTimestamp: 2026-12-04 20:19:32.730446 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 3
NumberDataPoints #2
Data point attributes:
     -> parc.station: Str(ST-PEYROU)
StartTimestamp: 2026-12-04 20:19:32.731497 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 5
NumberDataPoints #3
Data point attributes:
     -> parc.station: Str(ST-COMEDIE)
StartTimestamp: 2026-12-04 20:19:32.727803 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 6
NumberDataPoints #4
Data point attributes:
     -> parc.station: Str(ST-TRIOLET)
StartTimestamp: 2026-12-04 20:19:32.732796 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 2
NumberDataPoints #5
Data point attributes:
     -> parc.station: Str(ST-ARCEAUX)
StartTimestamp: 2026-12-04 20:19:32.723229 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Value: 5
ScopeMetrics #3
ScopeMetrics SchemaURL: https://opentelemetry.io/schemas/1.41.0
InstrumentationScope io.opentelemetry.tomcat-10.0 2.32.0-alpha
Metric #0
Descriptor:
     -> Name: http.server.request.duration
     -> Description: Duration of HTTP server requests.
     -> Unit: s
     -> DataType: Histogram
     -> AggregationTemporality: Cumulative
HistogramDataPoints #0
Data point attributes:
     -> http.request.method: Str(GET)
     -> http.response.status_code: Int(200)
     -> http.route: Str(/stations)
     -> network.protocol.version: Str(1.1)
     -> url.scheme: Str(http)
StartTimestamp: 2026-12-04 20:19:37.261772 +0000 UTC
Timestamp: 2026-12-04 20:19:50.487332 +0000 UTC
Count: 4`;

const DEPART = { 'ST-ARCEAUX': 5, 'ST-COMEDIE': 6, 'ST-GARE': 0, 'ST-MOSSON': 3, 'ST-PEYROU': 5, 'ST-TRIOLET': 2 };

/** La réponse de GET /stations du parc, réduite aux champs lus. */
const api = (valeurs) => Object.entries(valeurs).map(([code, velosDisponibles]) => ({
  code, velosDisponibles, horsService: code === 'ST-PEYROU',
}));

test("pointsDepuisDebug : les six points d'un export réel", () => {
  assert.deepEqual(pointsDepuisDebug(EXPORT_DEPART), DEPART);
});

test("pointsDepuisDebug : le dernier export l'emporte, station par station", () => {
  const points = pointsDepuisDebug(`${EXPORT_DEPART}\n${EXPORT_VIDEE}`);
  assert.deepEqual(points, { ...DEPART, 'ST-MOSSON': 0 });
  assert.equal(pointsDepuisDebug(`${EXPORT_VIDEE}\n${EXPORT_DEPART}`)['ST-MOSSON'], 3);
});

test("pointsDepuisDebug : les autres métriques sont ignorées, même avec un attribut ou une valeur", () => {
  //  Le pool de connexions a des points (pool.name, Value: 10) avant la jauge, et
  //  http.server.request.duration des histogrammes après.
  assert.ok(SANS_FILTRE.includes('db.client.connections.usage'));
  assert.ok(SANS_FILTRE.includes('http.server.request.duration'));
  assert.deepEqual(pointsDepuisDebug(SANS_FILTRE), DEPART);
});

test('pointsDepuisDebug : une jauge du même nom venue d\'un autre service ou d\'une autre portée est ignorée', () => {
  assert.equal(SERVICE, 'parc');
  assert.equal(PORTEE, 'hai913i.tp3.parc');
  const autreService = EXPORT_DEPART.replace('-> service.name: Str(parc)', '-> service.name: Str(locations)');
  assert.notEqual(autreService, EXPORT_DEPART);
  assert.deepEqual(pointsDepuisDebug(autreService), {});
  const sansService = EXPORT_DEPART.replace(/^.*-> service\.name: Str\(parc\)\n/m, '');
  assert.deepEqual(pointsDepuisDebug(sansService), {});
  const autrePortee = EXPORT_DEPART.replace('InstrumentationScope hai913i.tp3.parc 1.0.0', 'InstrumentationScope autre 1.0.0');
  assert.deepEqual(pointsDepuisDebug(autrePortee), {});
  //  Un export d'un autre service, puis un export du parc : seul le second compte.
  assert.deepEqual(pointsDepuisDebug(`${autreService}\n${EXPORT_VIDEE}`), { ...DEPART, 'ST-MOSSON': 0 });
});

test('pointsDepuisDebug : un point avec un attribut en plus est ignoré', () => {
  const enPlus = EXPORT_DEPART.replace('     -> parc.station: Str(ST-MOSSON)\n',
    '     -> parc.station: Str(ST-MOSSON)\n     -> abonne: Str(factice)\n');
  assert.notEqual(enPlus, EXPORT_DEPART);
  const { 'ST-MOSSON': _, ...sansMosson } = DEPART;
  assert.deepEqual(pointsDepuisDebug(enPlus), sansMosson);
});

test("pointsDepuisDebug : rien quand la jauge n'apparaît pas", () => {
  assert.deepEqual(pointsDepuisDebug(''), {});
  const sansJauge = SANS_FILTRE.slice(0, SANS_FILTRE.indexOf(`Name: ${JAUGE}`));
  assert.deepEqual(pointsDepuisDebug(sansJauge), {});
});

test("comparerJaugeEtApi : égalité station par station, et les deux sommes", () => {
  const c = comparerJaugeEtApi(DEPART, api(DEPART));
  assert.equal(c.ok, true);
  assert.equal(c.lignes.length, 6);
  assert.equal(c.sommeJauge, 21);
  assert.equal(c.sommeApi, 21);
  assert.deepEqual(c.enTrop, []);
});

test("comparerJaugeEtApi : un écart, un point manquant ou une station inconnue de l'API échouent", () => {
  assert.equal(comparerJaugeEtApi({ ...DEPART, 'ST-MOSSON': 2 }, api(DEPART)).ok, false);
  const { 'ST-GARE': _, ...sansGare } = DEPART;
  const manquant = comparerJaugeEtApi(sansGare, api(DEPART));
  assert.equal(manquant.ok, false);
  assert.equal(manquant.lignes.find((l) => l.code === 'ST-GARE').jauge, null);
  const enTrop = comparerJaugeEtApi({ ...DEPART, inconnue: 1 }, api(DEPART));
  assert.equal(enTrop.ok, false);
  assert.deepEqual(enTrop.enTrop, ['inconnue']);
  assert.equal(comparerJaugeEtApi({}, []).ok, false);
});

/** Une lecture telle que la construit le script. */
const lecture = (jauge, valeursApi, attendu) => ({
  titre: 'essai', jauge, comparaison: comparerJaugeEtApi(jauge, api(valeursApi)), attendu, enCourse: 0,
});

test("codeDeSortie : 0 quand tout concorde, avec les valeurs attendues pour la station vidée", () => {
  const videe = { ...DEPART, 'ST-MOSSON': 0 };
  const lectures = [lecture(DEPART, DEPART), lecture(videe, videe, 0), lecture(DEPART, DEPART, 3)];
  assert.equal(codeDeSortie(lectures, true), 0);
});

test("codeDeSortie : 1 sur un écart, une valeur inattendue, un statut ou une fuite", () => {
  const videe = { ...DEPART, 'ST-MOSSON': 0 };
  assert.equal(codeDeSortie([lecture({ ...DEPART, 'ST-MOSSON': 1 }, videe)], true), 1);
  assert.equal(codeDeSortie([lecture(DEPART, DEPART, 0)], true), 1);
  assert.equal(codeDeSortie([lecture(DEPART, DEPART)], false), 1);
  assert.equal(codeDeSortie([lecture(DEPART, DEPART)], true, true), 1);
});

test("codeDeSortie : 2 sans lecture, ou quand une lecture ne trouve aucun point de la jauge", () => {
  assert.equal(codeDeSortie([], true), 2);
  assert.equal(codeDeSortie([lecture(DEPART, DEPART), lecture({}, DEPART)], true), 2);
});

test("formaterLecture : une ligne par station, la station hors service signalée, ECHEC sur un écart", () => {
  const texte = formaterLecture(lecture({ ...DEPART, 'ST-MOSSON': 1 }, { ...DEPART, 'ST-MOSSON': 0 }, 0)).join('\n');
  assert.match(texte, /ST-PEYROU\s+5\s+5\s+OK\s+\(hors service\)/);
  assert.match(texte, /ST-MOSSON\s+1\s+0\s+ECHEC/);
  assert.match(texte, /ECHEC ST-MOSSON vaut 1 \(attendu 0\)/);
});

test("chaque état est tenu au moins deux intervalles d'export, et ST-MOSSON est la station vidée", () => {
  assert.ok(TENUE_MS > 2 * INTERVALLE_METRIQUES_MS);
  assert.equal(STATION_VIDEE, 'ST-MOSSON');
});
