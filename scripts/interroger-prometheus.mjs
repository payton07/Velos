/**
 * La jauge des vélos disponibles, lue dans Prometheus (bonus D4).
 *
 * <p>Le Collector expose la jauge de D3 au format de Prometheus sur collector:8889,
 * dans le réseau du projet ; le conteneur velos-prometheus la lit toutes les 5 s.
 * Ce script n'interroge que l'API de lecture de Prometheus (127.0.0.1:9095) :</p>
 * <ol>
 *   <li>la cible : le job collector doit être up ;</li>
 *   <li>le nom de la métrique, tel que Prometheus le connaît (les points du nom
 *       OpenTelemetry deviennent des tirets bas) ;</li>
 *   <li>la valeur courante, une ligne par station, comparée à GET /stations du parc ;</li>
 *   <li>la cardinalité réelle, comptée par Prometheus lui-même (count) ;</li>
 *   <li>la suite des valeurs de ST-MOSSON sur les dix dernières minutes, au pas de
 *       5 s : le creux que laisse observer-disponibilites.mjs (3, puis 0, puis 3) ;</li>
 *   <li>la confidentialité : chaque étiquette de chaque série du parc est dans une
 *       liste blanche, chaque station est l'un des six codes, aucune valeur ne
 *       contient le mot de passe ni l'adresse.</li>
 * </ol>
 *
 *     node scripts/interroger-prometheus.mjs
 *
 * <p>Il faut la chaîne lancée (observabilite/docker-compose.yml) et le parc démarré
 * avec --agent ; pour le creux, observer-disponibilites.mjs joué moins de dix
 * minutes avant. Il écrit preuves/metriques/prometheus.txt et
 * preuves/metriques/prometheus-series.json seulement en code 0.</p>
 *
 * <p>Code de sortie : 0 si tout est conforme ; 1 si une valeur, la cardinalité, le
 * creux ou une étiquette ne va pas, ou s'il y a une fuite ; 2 si le parc ou
 * Prometheus ne répond pas, si la cible collector n'est pas up, ou si Prometheus n'a
 * aucune série de la jauge.</p>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INTERVALLE_METRIQUES_MS, RACINE, SERVICES, URL_PARC, URL_PROMETHEUS, appeler, attendreStabilite, dormir,
  portOccupe,
} from './lib.mjs';
import { fuites } from './requetes-hostiles.mjs';

/** Le nom attendu : parc.velos.disponibles, dont les points deviennent des tirets bas. */
export const NOM_ATTENDU = 'parc_velos_disponibles';

/** Le job de la cible, celui de prometheus.yml ; c'est lui que porte la série up. */
export const JOB_CIBLE = 'collector';

/** Le job des séries du parc : le Collector y écrit service.name, gardé par honor_labels. */
export const JOB_PARC = 'parc';

/** Les six codes du parc, ceux que garde aussi filter/metriques. */
export const STATIONS = ['ST-ARCEAUX', 'ST-COMEDIE', 'ST-GARE', 'ST-MOSSON', 'ST-PEYROU', 'ST-TRIOLET'];

/** La station que vide puis remplit observer-disponibilites.mjs. */
export const STATION_VIDEE = 'ST-MOSSON';

/** La fenêtre et le pas de la requête sur une durée. */
export const FENETRE_S = 600;
export const PAS_S = 5;

/**
 * Les étiquettes permises, établies sur ce que Prometheus a réellement reçu du
 * Collector. Pour la jauge : son nom, job (service.name) et instance
 * (service.instance.id), la portée (otel_scope_name, otel_scope_version) et la
 * station. otel_scope_schema_url est écrite vide par le Collector, et Prometheus
 * ne garde pas une étiquette vide. Pour target_info, la seule série qui porte les
 * attributs de ressource : ceux que le parc garde après otel.resource.disabled.keys.
 */
export const ETIQUETTES_JAUGE = ['__name__', 'instance', 'job', 'otel_scope_name', 'otel_scope_version', 'parc_station'];
export const ETIQUETTES_TARGET_INFO = [
  '__name__', 'instance', 'job', 'host_arch', 'os_description', 'os_type', 'os_version', 'process_pid',
  'process_runtime_description', 'process_runtime_name', 'process_runtime_version', 'service_version',
  'telemetry_distro_name', 'telemetry_distro_version', 'telemetry_sdk_language', 'telemetry_sdk_name',
  'telemetry_sdk_version',
];

/** Ce que l'agent retire de la ressource (scripts/lib.mjs) et qui ne doit pas revenir ici. */
export const ETIQUETTES_INTERDITES = ['process_command_line', 'process_command_args', 'process_executable_path', 'host_name'];

/** Les seules métriques que Prometheus doit connaître : la jauge, target_info, et les siennes sur la cible. */
export const METRIQUES_DE_PROMETHEUS = ['up', 'scrape_duration_seconds', 'scrape_samples_scraped',
  'scrape_samples_post_metric_relabeling', 'scrape_series_added'];

/** Le temps qu'on laisse à une ancienne instance du parc pour sortir (metric_expiration: 1m, plus une marge). */
export const EXPIRATION_MS = 75000;

/** Le dossier des preuves ; il n'est pas versionné. */
export const DOSSIER_METRIQUES = path.join(RACINE, 'preuves', 'metriques');

/**
 * Le nom de la jauge parmi ceux que connaît Prometheus (/api/v1/label/__name__/values).
 * On prend le nom attendu s'il y est, sinon une variante qui commence par lui (un
 * suffixe d'unité, par exemple), sinon null.
 */
export function nomDeLaJauge(noms) {
  if (noms.includes(NOM_ATTENDU)) return NOM_ATTENDU;
  return noms.find((n) => n.startsWith(`${NOM_ATTENDU}_`)) ?? null;
}

/** Les noms de métriques que Prometheus connaît en plus de la jauge, de target_info et des siennes. */
export function nomsInattendus(noms, jauge) {
  const permis = new Set([jauge, 'target_info', ...METRIQUES_DE_PROMETHEUS]);
  return noms.filter((n) => !permis.has(n));
}

/**
 * Une ligne par série d'une réponse de /api/v1/query sur la jauge : station,
 * instance et valeur, triées par station.
 */
export function seriesParStation(donnees) {
  return (donnees?.result ?? [])
    .map((r) => ({ station: r.metric.parc_station ?? null, instance: r.metric.instance ?? null, valeur: Number(r.value[1]) }))
    .sort((a, b) => String(a.station).localeCompare(String(b.station)) || String(a.instance).localeCompare(String(b.instance)));
}

/** Les valeurs d'un vecteur rendu par count by (étiquette) : étiquette vers nombre. */
export function compteParEtiquette(donnees, etiquette) {
  return Object.fromEntries((donnees?.result ?? []).map((r) => [r.metric[etiquette] ?? '', Number(r.value[1])]));
}

/**
 * Compare les séries lues dans Prometheus à GET /stations du parc.
 *
 * @return une ligne par station de l'API, les stations lues en trop, et ok si chaque
 *         station a exactement une série, de même valeur, et qu'il n'y en a pas d'autre
 */
export function controlerStations(series, stations) {
  const lignes = stations.map((s) => {
    const lues = series.filter((x) => x.station === s.code);
    return {
      code: s.code, api: s.velosDisponibles, horsService: s.horsService,
      prometheus: lues.length === 1 ? lues[0].valeur : null, series: lues.length,
      ok: lues.length === 1 && lues[0].valeur === s.velosDisponibles,
    };
  });
  const connus = new Set(stations.map((s) => s.code));
  const enTrop = [...new Set(series.map((x) => x.station).filter((c) => !connus.has(c)))];
  return { lignes, enTrop, ok: lignes.length > 0 && lignes.every((l) => l.ok) && enTrop.length === 0 };
}

/**
 * Les étiquettes qui sortent de la liste blanche, dans une réponse de /api/v1/series.
 * Une série d'une autre métrique que la jauge ou target_info est signalée entière.
 */
export function etiquettesNonPermises(series, jauge) {
  const permises = { [jauge]: new Set(ETIQUETTES_JAUGE), target_info: new Set(ETIQUETTES_TARGET_INFO) };
  const ecarts = [];
  for (const s of series) {
    const liste = permises[s.__name__];
    if (!liste) {
      ecarts.push({ metrique: s.__name__ ?? '(sans nom)', etiquette: '(métrique inattendue)' });
      continue;
    }
    for (const e of Object.keys(s)) if (!liste.has(e)) ecarts.push({ metrique: s.__name__, etiquette: e });
  }
  return ecarts;
}

/** Les étiquettes de ressource que l'agent ne doit jamais envoyer, présentes sur une série. */
export function etiquettesInterdites(series) {
  return series.flatMap((s) => ETIQUETTES_INTERDITES.filter((e) => e in s).map((e) => ({ metrique: s.__name__, etiquette: e })));
}

/** Les stations d'une réponse de /api/v1/series qui ne sont pas l'un des six codes. */
export function stationsInconnues(series, jauge) {
  return series.filter((s) => s.__name__ === jauge && !STATIONS.includes(s.parc_station)).map((s) => s.parc_station ?? '(absente)');
}

/**
 * Une suite de valeurs [instant, "valeur"] (query_range), résumée en paliers : une
 * valeur, son premier et son dernier instant, et le nombre de points.
 */
export function paliers(valeurs) {
  const sortie = [];
  for (const [t, v] of valeurs) {
    const n = Number(v);
    const dernier = sortie.at(-1);
    if (dernier && dernier.valeur === n) {
      dernier.fin = t;
      dernier.points += 1;
    } else {
      sortie.push({ valeur: n, debut: t, fin: t, points: 1 });
    }
  }
  return sortie;
}

/**
 * Le premier creux d'une suite de paliers : une valeur positive, puis 0, puis de
 * nouveau la même valeur. Rend ses trois paliers, ou null.
 */
export function creux(suite) {
  for (let i = 1; i + 1 < suite.length; i += 1) {
    const [avant, pendant, apres] = [suite[i - 1], suite[i], suite[i + 1]];
    if (pendant.valeur === 0 && avant.valeur > 0 && apres.valeur === avant.valeur) return { avant, pendant, apres };
  }
  return null;
}

/**
 * Le code de sortie.
 *
 * @return 2 si aucune série de la jauge n'a été lue ; 1 si une station, la
 *         cardinalité, le creux, un nom, une étiquette ou une valeur ne va pas ; 0 sinon
 */
export function codeDeSortie({
  series, controle, cardinalite, instances, creuxVu, noms, etiquettes, interdites, inconnues, fuite,
}) {
  if (!series || series.length === 0) return 2;
  const conforme = controle.ok && cardinalite === STATIONS.length && instances === 1 && creuxVu
    && noms.length === 0 && etiquettes.length === 0 && interdites.length === 0 && inconnues.length === 0 && !fuite;
  return conforme ? 0 : 1;
}

/** Un instant de Prometheus (secondes), en heure UTC. */
const heure = (t) => new Date(t * 1000).toISOString().slice(11, 19);

/** Les paliers d'une suite, une ligne chacun. */
export function formaterPaliers(suite) {
  return suite.map((p) => `  ${String(p.valeur).padStart(3)}   de ${heure(p.debut)} à ${heure(p.fin)} UTC   (${p.points} point(s))`);
}

/** Interroge l'API de Prometheus et rend son champ data ; lève une erreur sinon. */
async function api(chemin, parametres = {}) {
  const url = new URL(`${URL_PROMETHEUS}${chemin}`);
  for (const [cle, valeur] of Object.entries(parametres)) url.searchParams.append(cle, valeur);
  const r = await appeler(url.toString());
  if (r.statut !== 200 || r.corps?.status !== 'success') {
    throw new Error(`${chemin} : ${r.statut} ${r.corps?.error ?? ''}`.trim());
  }
  return r.corps.data;
}

async function stationsDuParc() {
  const r = await appeler(`${URL_PARC}/stations`);
  if (r.statut !== 200 || !Array.isArray(r.corps)) throw new Error(`GET /stations du parc : ${r.statut}`);
  return r.corps;
}

async function principal() {
  if (!(await portOccupe(SERVICES.parc.port))) {
    console.error('le parc n\'écoute pas sur le port 8081 : node scripts/demarrer.mjs parc --agent');
    process.exitCode = 2;
    return;
  }
  const sortie = [`Jauge des vélos disponibles (bonus D4), lue dans Prometheus (${URL_PROMETHEUS})`,
    `exécution du ${new Date().toISOString()}`, ''];
  console.log(sortie.join('\n'));
  const dire = (...lignes) => {
    console.log(lignes.join('\n'));
    sortie.push(...lignes);
  };

  let jauge;
  let series;
  let controle;
  let actives;
  let cardinalite;
  let parNom;
  let tous;
  let suite;
  let vu;
  let serieParc;
  try {
    //  1. La cible : sans elle, rien de ce qui suit n'a de sens.
    const cibles = (await api('/api/v1/targets')).activeTargets ?? [];
    const cible = cibles.find((c) => c.labels?.job === JOB_CIBLE);
    if (!cible || cible.health !== 'up') {
      console.error(`la cible ${JOB_CIBLE} n'est pas up dans Prometheus `
        + `(${cible ? `${cible.health}, ${cible.lastError}` : 'absente'}) : le Collector tourne-t-il ?`);
      process.exitCode = 2;
      return;
    }
    dire('--- la cible ---', `  job ${cible.labels.job}, ${cible.scrapeUrl} : ${cible.health}`, '');

    //  2. Le nom.
    tous = await api('/api/v1/label/__name__/values');
    jauge = nomDeLaJauge(tous);
    if (!jauge) {
      console.error(`aucune série ${NOM_ATTENDU} dans Prometheus : le parc a-t-il été démarré avec --agent, `
        + 'et le Collector a-t-il l\'exportateur prometheus ?');
      process.exitCode = 2;
      return;
    }
    dire('--- les noms de métriques connus de Prometheus ---', `  ${tous.join(', ')}`,
      `  la jauge : ${jauge}`, '');

    //  3. Une seule instance du parc : après un redémarrage, l'ancienne reste jusqu'à
    //  ce que le Collector l'oublie (metric_expiration: 1m).
    const debut = Date.now();
    for (;;) {
      actives = compteParEtiquette(await api('/api/v1/query', { query: `count by (instance) (${jauge})` }), 'instance');
      if (Object.keys(actives).length <= 1 || Date.now() - debut > EXPIRATION_MS) break;
      await dormir(INTERVALLE_METRIQUES_MS);
    }

    //  4. La valeur courante, comparée à l'API. Un mouvement met jusqu'à deux
    //  intervalles (export, puis lecture) à arriver : on relit jusqu'à l'accord.
    let stations = [];
    series = await attendreStabilite(async () => {
      stations = await stationsDuParc();
      return seriesParStation(await api('/api/v1/query', { query: jauge }));
    }, {
      pas: INTERVALLE_METRIQUES_MS / 2, essais: 8, stables: 1,
      pret: (lues) => controlerStations(lues, stations).ok,
    });
    if (series.length === 0) {
      console.error(`Prometheus connaît ${jauge}, mais n'en a aucune série en ce moment : le parc est-il arrêté ?`);
      process.exitCode = 2;
      return;
    }
    controle = controlerStations(series, stations);
    dire(`--- ${jauge}, valeur courante, comparée à GET /stations ---`,
      '  station      Prometheus   API   instance');
    for (const l of controle.lignes) {
      const s = series.find((x) => x.station === l.code);
      dire(`  ${l.code.padEnd(11)}  ${String(l.prometheus ?? '-').padStart(10)}  ${String(l.api).padStart(4)}   `
        + `${s?.instance ?? '-'}   ${l.ok ? 'OK' : `ECHEC (${l.series} série(s))`}${l.horsService ? '   (hors service)' : ''}`);
    }
    for (const code of controle.enTrop) dire(`  ECHEC  série pour une station inconnue de l'API : ${code}`);
    dire('');

    //  5. La cardinalité, comptée par Prometheus.
    cardinalite = Number((await api('/api/v1/query', { query: `count(${jauge})` })).result?.[0]?.value?.[1] ?? 0);
    parNom = compteParEtiquette(await api('/api/v1/query', { query: 'count by (__name__) ({__name__=~".+"})' }), '__name__');
    const instances = Object.keys(actives).length;
    dire('--- cardinalité ---',
      `  count(${jauge}) = ${cardinalite}   ${cardinalite === STATIONS.length ? 'OK' : 'ECHEC'} (attendu ${STATIONS.length})`,
      `  count by (instance) (${jauge}) :`,
      ...Object.entries(actives).map(([i, n]) => `    ${i}  ${n}`),
      `  ${instances === 1 ? 'OK   ' : 'ECHEC'} instance(s) du parc : ${instances} (attendu 1)`,
      '  count by (__name__) ({__name__=~".+"}) :',
      ...Object.entries(parNom).sort(([a], [b]) => a.localeCompare(b)).map(([n, c]) => `    ${n.padEnd(38)} ${c}`));
    const inattendus = nomsInattendus(tous, jauge);
    dire(`  ${inattendus.length === 0 ? 'OK   ' : 'ECHEC'} aucune autre métrique que la jauge, target_info et `
      + `celles de Prometheus${inattendus.length ? ` : ${inattendus.join(', ')}` : ''}`, '');

    //  6. Le creux de ST-MOSSON, sur dix minutes, ancrées sur l'horloge de Prometheus.
    const maintenant = Number((await api('/api/v1/query', { query: 'time()' })).result[1]);
    const instance = Object.keys(actives)[0];
    const selecteur = `${jauge}{parc_station="${STATION_VIDEE}",instance="${instance}"}`;
    const plage = await api('/api/v1/query_range', {
      query: selecteur, start: String(maintenant - FENETRE_S), end: String(maintenant), step: String(PAS_S),
    });
    suite = paliers(plage.result?.[0]?.values ?? []);
    vu = creux(suite);
    dire(`--- ${STATION_VIDEE} sur ${FENETRE_S / 60} min, au pas de ${PAS_S} s (query_range, de `
      + `${heure(maintenant - FENETRE_S)} à ${heure(maintenant)} UTC) ---`, ...formaterPaliers(suite),
    vu
      ? `  OK    creux : ${vu.avant.valeur} -> 0 -> ${vu.apres.valeur}, à 0 de ${heure(vu.pendant.debut)} à `
        + `${heure(vu.pendant.fin)} UTC (${vu.pendant.points} point(s))`
      : `  ECHEC aucun creux ${STATION_VIDEE} -> 0 -> retour : jouer node scripts/observer-disponibilites.mjs, `
        + 'puis relancer dans les dix minutes', '');

    //  7. Les étiquettes de toutes les séries du parc.
    serieParc = await api('/api/v1/series', { 'match[]': `{job="${JOB_PARC}"}` });
  } catch (e) {
    console.error(`Prometheus ou le parc ne répond pas (${e.message}) : `
      + 'docker compose -f observabilite/docker-compose.yml up -d');
    process.exitCode = 2;
    return;
  }

  const etiquettes = etiquettesNonPermises(serieParc, jauge);
  const interdites = etiquettesInterdites(serieParc);
  const inconnues = stationsInconnues(serieParc, jauge);
  const valeurs = JSON.stringify(serieParc);
  const fuitesSeries = fuites(valeurs);
  const nomsEtiquettes = (nom) => [...new Set(serieParc.filter((s) => s.__name__ === nom).flatMap(Object.keys))].sort();
  dire(`--- étiquettes des séries {job="${JOB_PARC}"} (/api/v1/series) ---`,
    `  ${serieParc.length} série(s) : ${serieParc.filter((s) => s.__name__ === jauge).length} de la jauge, `
      + `${serieParc.filter((s) => s.__name__ === 'target_info').length} target_info`,
    `  ${jauge} : ${nomsEtiquettes(jauge).join(', ')}`,
    `  target_info : ${nomsEtiquettes('target_info').join(', ')}`,
    `  ${etiquettes.length === 0 ? 'OK   ' : 'ECHEC'} chaque étiquette est dans la liste blanche`
      + `${etiquettes.length ? ` : ${etiquettes.map((x) => `${x.metrique}.${x.etiquette}`).join(', ')}` : ''}`,
    `  ${inconnues.length === 0 ? 'OK   ' : 'ECHEC'} chaque parc_station est l'un des six codes`
      + `${inconnues.length ? ` : ${inconnues.join(', ')}` : ''}`,
    `  ${interdites.length === 0 ? 'OK   ' : 'ECHEC'} target_info sans ${ETIQUETTES_INTERDITES.join(', ')}`,
    `  ${fuitesSeries.length === 0 ? 'OK   ' : 'ECHEC'} aucune valeur ne contient le mot de passe ni l'adresse`
      + ` (${valeurs.length} caractères lus)`);

  const texte = `${sortie.join('\n')}\n`;
  const fuite = fuitesSeries.length > 0 || fuites(texte).length > 0;
  const code = codeDeSortie({
    series, controle, cardinalite, instances: Object.keys(actives).length, creuxVu: vu !== null,
    noms: nomsInattendus(tous, jauge), etiquettes, interdites, inconnues, fuite,
  });
  if (fuite) {
    console.error('ECHEC : une donnée saisie est sortie ; rien n\'est écrit.');
  } else if (code !== 0) {
    console.log('\nECHEC : voir les lignes ECHEC ci-dessus. Rien n\'est écrit : les preuves précédentes sont gardées.');
  } else {
    fs.mkdirSync(DOSSIER_METRIQUES, { recursive: true });
    const fichier = path.join(DOSSIER_METRIQUES, 'prometheus.txt');
    const fichierSeries = path.join(DOSSIER_METRIQUES, 'prometheus-series.json');
    fs.writeFileSync(fichier, texte, 'utf8');
    fs.writeFileSync(fichierSeries, `${JSON.stringify(serieParc, null, 2)}\n`, 'utf8');
    const relatif = (f) => path.relative(RACINE, f).split(path.sep).join('/');
    console.log(`\nOK : Prometheus a les six séries du parc, égales à l'API. Sortie conservée dans `
      + `${relatif(fichier)} et ${relatif(fichierSeries)}.`);
  }
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
