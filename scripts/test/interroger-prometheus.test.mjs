/**
 * Tests de scripts/interroger-prometheus.mjs (bonus D4).
 *
 * <p>Les réponses sont de vraies réponses de l'API de velos-prometheus (champ data),
 * copiées juste après observer-disponibilites.mjs : la jauge au pas courant
 * (/api/v1/query), son compte par instance, les séries du parc (/api/v1/series), et
 * les valeurs de ST-MOSSON sur dix minutes au pas de 5 s (/api/v1/query_range), avec
 * GET /stations du parc au même moment.</p>
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ETIQUETTES_INTERDITES, NOM_ATTENDU, STATIONS, codeDeSortie, compteParEtiquette, controlerStations, creux,
  etiquettesInterdites, etiquettesNonPermises, nomDeLaJauge, nomsInattendus, paliers, seriesParStation,
  stationsInconnues,
} from '../interroger-prometheus.mjs';
import { ADRESSE, SECRET, fuites } from '../requetes-hostiles.mjs';

const REPONSE_QUERY = {"resultType": "vector", "result": [{"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-ARCEAUX"}, "value": [1796420336.538, "5"]}, {"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-COMEDIE"}, "value": [1796420336.538, "6"]}, {"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-GARE"}, "value": [1796420336.538, "0"]}, {"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-MOSSON"}, "value": [1796420336.538, "3"]}, {"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-PEYROU"}, "value": [1796420336.538, "5"]}, {"metric": {"__name__": "parc_velos_disponibles", "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5", "job": "parc", "otel_scope_name": "hai913i.tp3.parc", "otel_scope_version": "1.0.0", "parc_station": "ST-TRIOLET"}, "value": [1796420336.538, "2"]}]};

const REPONSE_COUNT_INSTANCE = {"resultType": "vector", "result": [{"metric": {"instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5"}, "value": [1796420336.556, "6"]}]};

const REPONSE_SERIES = [
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-ARCEAUX"
  },
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-COMEDIE"
  },
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-GARE"
  },
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-MOSSON"
  },
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-PEYROU"
  },
  {
    "__name__": "parc_velos_disponibles",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "otel_scope_name": "hai913i.tp3.parc",
    "otel_scope_version": "1.0.0",
    "parc_station": "ST-TRIOLET"
  },
  {
    "__name__": "target_info",
    "host_arch": "aarch64",
    "instance": "dc13d41c-f60e-47a8-af9d-f0c9226285c5",
    "job": "parc",
    "os_description": "Mac OS X 27.2",
    "os_type": "darwin",
    "os_version": "27.2",
    "process_pid": "96413",
    "process_runtime_description": "Eclipse Adoptium OpenJDK 64-Bit Server VM 21.0.5+11-LTS",
    "process_runtime_name": "OpenJDK Runtime Environment",
    "process_runtime_version": "21.0.5+11-LTS",
    "service_version": "1.0.0",
    "telemetry_distro_name": "opentelemetry-java-instrumentation",
    "telemetry_distro_version": "2.32.0",
    "telemetry_sdk_language": "java",
    "telemetry_sdk_name": "opentelemetry",
    "telemetry_sdk_version": "1.66.0"
  }
];

const VALEURS_MOSSON = [[1796420126.575, "3"], [1796420131.575, "3"], [1796420136.575, "3"], [1796420141.575, "3"], [1796420146.575, "3"], [1796420151.575, "3"], [1796420156.575, "3"], [1796420161.575, "3"], [1796420166.575, "3"], [1796420171.575, "3"], [1796420176.575, "3"], [1796420181.575, "3"], [1796420186.575, "3"], [1796420191.575, "3"], [1796420196.575, "3"], [1796420201.575, "3"], [1796420206.575, "3"], [1796420211.575, "3"], [1796420216.575, "3"], [1796420221.575, "3"], [1796420226.575, "3"], [1796420231.575, "3"], [1796420236.575, "3"], [1796420241.575, "3"], [1796420246.575, "3"], [1796420251.575, "3"], [1796420256.575, "3"], [1796420261.575, "3"], [1796420266.575, "3"], [1796420271.575, "3"], [1796420276.575, "3"], [1796420281.575, "3"], [1796420286.575, "3"], [1796420291.575, "3"], [1796420296.575, "3"], [1796420301.575, "0"], [1796420306.575, "0"], [1796420311.575, "0"], [1796420316.575, "3"], [1796420321.575, "3"], [1796420326.575, "3"], [1796420331.575, "3"], [1796420336.575, "3"]];

const STATIONS_API = [{"code": "ST-ARCEAUX", "nom": "Les Arceaux", "capacite": 12, "velosDisponibles": 5, "horsService": false}, {"code": "ST-COMEDIE", "nom": "Place de la Comédie", "capacite": 20, "velosDisponibles": 6, "horsService": false}, {"code": "ST-GARE", "nom": "Gare Saint-Roch", "capacite": 16, "velosDisponibles": 0, "horsService": false}, {"code": "ST-MOSSON", "nom": "Mosson", "capacite": 10, "velosDisponibles": 3, "horsService": false}, {"code": "ST-PEYROU", "nom": "Promenade du Peyrou", "capacite": 8, "velosDisponibles": 5, "horsService": true}, {"code": "ST-TRIOLET", "nom": "Campus Triolet", "capacite": 14, "velosDisponibles": 2, "horsService": false}];

/** Les noms que Prometheus connaissait (/api/v1/label/__name__/values). */
const NOMS = ['parc_velos_disponibles', 'scrape_duration_seconds', 'scrape_samples_post_metric_relabeling',
  'scrape_samples_scraped', 'scrape_series_added', 'target_info', 'up'];

const copie = (x) => JSON.parse(JSON.stringify(x));

test('nomDeLaJauge : le nom observé, ou une variante qui commence par lui, sinon null', () => {
  assert.equal(nomDeLaJauge(NOMS), NOM_ATTENDU);
  assert.equal(nomDeLaJauge(['up', 'parc_velos_disponibles_velo']), 'parc_velos_disponibles_velo');
  assert.equal(nomDeLaJauge(['up', 'target_info']), null);
  assert.equal(nomDeLaJauge(['parc_velos']), null);
  assert.equal(nomDeLaJauge(['parc_velos_disponiblesx']), null);
});

test('nomsInattendus : rien en plus de la jauge, de target_info et des métriques de Prometheus', () => {
  assert.deepEqual(nomsInattendus(NOMS, NOM_ATTENDU), []);
  assert.deepEqual(nomsInattendus([...NOMS, 'http_server_request_duration_seconds_bucket'], NOM_ATTENDU),
    ['http_server_request_duration_seconds_bucket']);
});

test('seriesParStation : une ligne par station, avec son instance et sa valeur en nombre', () => {
  const series = seriesParStation(REPONSE_QUERY);
  assert.deepEqual(series.map((s) => s.station), STATIONS);
  assert.deepEqual(series.map((s) => s.valeur), [5, 6, 0, 3, 5, 2]);
  assert.equal(new Set(series.map((s) => s.instance)).size, 1);
  //  Prometheus ne promet aucun ordre : on trie avant de comparer.
  const renverse = { result: [...REPONSE_QUERY.result].reverse() };
  assert.deepEqual(seriesParStation(renverse).map((s) => s.station), STATIONS);
  assert.deepEqual(seriesParStation({ result: [] }), []);
  assert.deepEqual(seriesParStation(undefined), []);
});

test('compteParEtiquette : count by (instance) donne 6 séries pour la seule instance du parc', () => {
  const parInstance = compteParEtiquette(REPONSE_COUNT_INSTANCE, 'instance');
  assert.deepEqual(Object.values(parInstance), [6]);
  assert.equal(Object.keys(parInstance)[0], REPONSE_QUERY.result[0].metric.instance);
});

test('controlerStations : la réponse réelle égale GET /stations, station par station', () => {
  const controle = controlerStations(seriesParStation(REPONSE_QUERY), STATIONS_API);
  assert.ok(controle.ok);
  assert.deepEqual(controle.enTrop, []);
  assert.deepEqual(controle.lignes.map((l) => [l.code, l.prometheus, l.api]),
    [['ST-ARCEAUX', 5, 5], ['ST-COMEDIE', 6, 6], ['ST-GARE', 0, 0], ['ST-MOSSON', 3, 3], ['ST-PEYROU', 5, 5],
      ['ST-TRIOLET', 2, 2]]);
});

test('controlerStations : une valeur différente, une station absente, en double ou en trop font échouer', () => {
  const series = seriesParStation(REPONSE_QUERY);
  const autre = series.map((s) => (s.station === 'ST-MOSSON' ? { ...s, valeur: 0 } : s));
  assert.ok(!controlerStations(autre, STATIONS_API).ok);
  assert.ok(!controlerStations(series.filter((s) => s.station !== 'ST-GARE'), STATIONS_API).ok);
  //  Deux instances du parc : deux séries pour chaque station.
  const doublees = [...series, ...series.map((s) => ({ ...s, instance: 'ancienne' }))];
  const controle = controlerStations(doublees, STATIONS_API);
  assert.ok(!controle.ok);
  assert.equal(controle.lignes[0].series, 2);
  const enTrop = controlerStations([...series, { station: 'ST-FAUSSE', instance: 'x', valeur: 1 }], STATIONS_API);
  assert.ok(!enTrop.ok);
  assert.deepEqual(enTrop.enTrop, ['ST-FAUSSE']);
  assert.ok(!controlerStations([], []).ok);
});

test('etiquettesNonPermises : les séries réelles du parc sont toutes dans la liste blanche', () => {
  assert.equal(REPONSE_SERIES.length, 7);
  assert.deepEqual(etiquettesNonPermises(REPONSE_SERIES, NOM_ATTENDU), []);
  assert.deepEqual(stationsInconnues(REPONSE_SERIES, NOM_ATTENDU), []);
  assert.deepEqual(etiquettesInterdites(REPONSE_SERIES), []);
});

test('etiquettesNonPermises : une étiquette en plus, ou une autre métrique, est signalée', () => {
  const series = copie(REPONSE_SERIES);
  series[0].abonne = 'A-0001';
  series.find((s) => s.__name__ === 'target_info').host_name = 'poste';
  series.push({ __name__: 'http_server_request_duration_seconds_count', job: 'parc', instance: 'x' });
  assert.deepEqual(etiquettesNonPermises(series, NOM_ATTENDU), [
    { metrique: NOM_ATTENDU, etiquette: 'abonne' },
    { metrique: 'target_info', etiquette: 'host_name' },
    { metrique: 'http_server_request_duration_seconds_count', etiquette: '(métrique inattendue)' },
  ]);
});

test('etiquettesInterdites : la ligne de commande, le chemin de java et le nom de la machine sur target_info', () => {
  const series = copie(REPONSE_SERIES);
  const info = series.find((s) => s.__name__ === 'target_info');
  const retirees = ['process_command_line', 'process_command_args', 'process_executable_path', 'host_name'];
  for (const e of retirees) info[e] = 'valeur';
  assert.deepEqual(etiquettesInterdites(series).map((x) => x.etiquette), retirees);
  assert.deepEqual(ETIQUETTES_INTERDITES, retirees);
});

test('stationsInconnues : une station hors des six codes, ou absente, est signalée', () => {
  const series = copie(REPONSE_SERIES);
  series[0].parc_station = 'ST-FAUSSE';
  delete series[1].parc_station;
  assert.deepEqual(stationsInconnues(series, NOM_ATTENDU), ['ST-FAUSSE', '(absente)']);
});

test('fuites : aucune valeur réelle ne contient le mot de passe ni l\'adresse, et on le verrait', () => {
  assert.deepEqual(fuites(JSON.stringify(REPONSE_SERIES)), []);
  const series = copie(REPONSE_SERIES);
  series[0].parc_station = SECRET;
  assert.ok(fuites(JSON.stringify(series)).length > 0);
  series[0].parc_station = ADRESSE;
  assert.ok(fuites(JSON.stringify(series)).length > 0);
});

test('paliers et creux : la suite réelle de ST-MOSSON passe de 3 à 0 puis revient à 3', () => {
  const suite = paliers(VALEURS_MOSSON);
  assert.deepEqual(suite.map((p) => p.valeur), [3, 0, 3]);
  assert.equal(suite.reduce((n, p) => n + p.points, 0), VALEURS_MOSSON.length);
  const vu = creux(suite);
  assert.ok(vu);
  assert.equal(vu.avant.valeur, 3);
  assert.equal(vu.apres.valeur, 3);
  assert.equal(vu.pendant.points, 3);
  assert.equal(vu.pendant.fin - vu.pendant.debut, 10);
});

test('creux : rien sans retour à la valeur de départ, ni sur une suite plate', () => {
  assert.equal(creux(paliers(VALEURS_MOSSON.filter(([, v]) => v === '3'))), null);
  const sansRetour = VALEURS_MOSSON.slice(0, VALEURS_MOSSON.findIndex(([, v]) => v === '0') + 3);
  assert.equal(creux(paliers(sansRetour)), null);
  assert.equal(creux(paliers([[1, '3'], [2, '0'], [3, '2']])), null);
  assert.equal(creux([]), null);
});

/** Ce qu'on a observé, conforme, pour le code de sortie. */
function observation(changement = {}) {
  const series = seriesParStation(REPONSE_QUERY);
  return {
    series,
    controle: controlerStations(series, STATIONS_API),
    cardinalite: 6,
    instances: 1,
    creuxVu: true,
    noms: [],
    etiquettes: [],
    interdites: [],
    inconnues: [],
    fuite: false,
    ...changement,
  };
}

test('codeDeSortie : 0 sur les réponses réelles', () => {
  assert.equal(codeDeSortie(observation()), 0);
});

test('codeDeSortie : 2 sans série de la jauge', () => {
  assert.equal(codeDeSortie(observation({ series: [] })), 2);
  assert.equal(codeDeSortie(observation({ series: null })), 2);
});

test('codeDeSortie : 1 dès qu\'un contrôle échoue', () => {
  const ko = { ok: false, lignes: [], enTrop: [] };
  for (const changement of [{ controle: ko }, { cardinalite: 7 }, { cardinalite: 12 }, { instances: 2 },
    { creuxVu: false }, { noms: ['autre'] }, { etiquettes: [{ metrique: NOM_ATTENDU, etiquette: 'abonne' }] },
    { interdites: [{ metrique: 'target_info', etiquette: 'host_name' }] }, { inconnues: ['ST-FAUSSE'] },
    { fuite: true }]) {
    assert.equal(codeDeSortie(observation(changement)), 1, JSON.stringify(changement));
  }
});
