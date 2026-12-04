/**
 * La jauge parc.velos.disponibles, lue à la sortie du Collector (bonus D3).
 *
 * <p>Le parc exporte sa jauge toutes les INTERVALLE_METRIQUES_MS ; le Collector ne
 * laisse passer qu'elle (filter/metriques) et l'écrit, point par point, dans ses
 * propres journaux (exportateur debug/metriques). Ce script lit ces journaux avec
 * `docker logs`, garde le dernier point de chaque station, et le compare à ce que
 * répond le parc au même moment (GET /stations, champ velosDisponibles).</p>
 *
 * <p>Il joue une séquence qui vide une station puis la remplit :</p>
 * <ol>
 *   <li>l'état de départ ;</li>
 *   <li>autant d'ouvertures à ST-MOSSON qu'elle a de vélos, puis une lecture : la
 *       jauge de ST-MOSSON doit valoir 0 ;</li>
 *   <li>une ouverture de plus, refusée par le parc (409, aucun vélo) ;</li>
 *   <li>la restitution de chaque vélo à ST-MOSSON, puis une lecture : la jauge doit
 *       être revenue à sa valeur de départ.</li>
 * </ol>
 * <p>Chaque état est tenu au moins deux intervalles d'export, plus une marge, avant
 * qu'on le lise : au moins un export complet a eu lieu après le dernier mouvement.</p>
 *
 *     node scripts/observer-disponibilites.mjs
 *
 * <p>Il faut la chaîne lancée (observabilite/docker-compose.yml) et les deux services
 * démarrés avec --agent. Il écrit preuves/metriques/disponibilites.txt seulement en
 * code 0, et après avoir vérifié qu'il ne contient ni le mot de passe ni l'adresse.</p>
 *
 * <p>Code de sortie : 0 si la jauge égale l'API à chaque lecture, avec les valeurs
 * attendues pour ST-MOSSON et les statuts attendus ; 1 sinon ; 2 si un service ou le
 * Collector ne répond pas, ou si aucun point de la jauge n'est lu.</p>
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  INTERVALLE_METRIQUES_MS, RACINE, SERVICES, URL_LOCATIONS, URL_PARC, appeler, dormir, portOccupe,
} from './lib.mjs';
import { ADRESSE, SECRET, fuites } from './requetes-hostiles.mjs';
import { etatRequis } from './scenarios-ajoutes.mjs';

/** Le nom de la jauge, celui que garde le filtre du Collector. */
export const JAUGE = 'parc.velos.disponibles';

/** Le conteneur du Collector (observabilite/docker-compose.yml). */
export const CONTENEUR = 'velos-collector';

/** La station qu'on vide puis qu'on remplit. */
export const STATION_VIDEE = 'ST-MOSSON';

/** Le temps qu'on tient chaque état avant de le lire : deux exports, plus une marge. */
export const TENUE_MS = 2 * INTERVALLE_METRIQUES_MS + 2000;

/** Le dossier où l'on conserve l'observation ; il n'est pas versionné. */
export const DOSSIER_METRIQUES = path.join(RACINE, 'preuves', 'metriques');

/** Le service et la portée dont la jauge doit venir, ceux que garde aussi le filtre du Collector. */
export const SERVICE = 'parc';
export const PORTEE = 'hai913i.tp3.parc';

/**
 * Les points de la jauge dans la sortie de l'exportateur debug (verbosity: detailed).
 *
 * <p>On ne lit que les points rangés sous le descripteur de la jauge, dans une ressource
 * dont service.name vaut parc et dans la portée hai913i.tp3.parc : un autre nom de
 * métrique, un autre service ou une autre portée arrête la lecture. Un point qui a un
 * autre attribut que parc.station est ignoré. Pour chaque station, on garde le dernier
 * point lu, c'est-à-dire celui du dernier export.</p>
 *
 * @param texte la sortie de `docker logs` du Collector
 * @return un objet code de station vers valeur, vide si la jauge n'apparaît pas
 */
export function pointsDepuisDebug(texte) {
  const points = {};
  let service = null;
  let dansRessource = false;
  let portee = null;
  let dansLaJauge = false;
  let point = null;
  for (const ligne of texte.split(/\r?\n/)) {
    if (/\bResourceMetrics #\d+/.test(ligne)) {
      service = null;
      portee = null;
      dansLaJauge = false;
      point = null;
      continue;
    }
    if (/^Resource attributes:/.test(ligne)) {
      dansRessource = true;
      continue;
    }
    if (/^ScopeMetrics #\d+/.test(ligne)) {
      dansRessource = false;
      portee = null;
      dansLaJauge = false;
      point = null;
      continue;
    }
    const nomService = /^\s*-> service\.name: Str\((.*)\)\s*$/.exec(ligne);
    if (dansRessource && nomService) {
      service = nomService[1];
      continue;
    }
    const scope = /^InstrumentationScope (\S+)/.exec(ligne);
    if (scope) {
      portee = scope[1];
      continue;
    }
    const nom = /^\s*-> Name: (\S+)\s*$/.exec(ligne);
    if (nom) {
      dansLaJauge = nom[1] === JAUGE && service === SERVICE && portee === PORTEE;
      point = null;
      continue;
    }
    if (!dansLaJauge) continue;
    if (/^NumberDataPoints #\d+/.test(ligne)) {
      point = { station: null, attributs: 0 };
      continue;
    }
    if (point === null) continue;
    const attribut = /^\s*-> ([^:]+): (.*)$/.exec(ligne);
    if (attribut) {
      point.attributs += 1;
      const station = /^Str\((.*)\)\s*$/.exec(attribut[2]);
      if (attribut[1] === 'parc.station' && station) point.station = station[1];
      continue;
    }
    const valeur = /^Value: (-?\d+)\s*$/.exec(ligne);
    if (valeur) {
      if (point.station !== null && point.attributs === 1) points[point.station] = Number(valeur[1]);
      point = null;
    }
  }
  return points;
}

/**
 * Compare la jauge à ce que répond le parc, station par station.
 *
 * @param jauge les points lus par pointsDepuisDebug
 * @param stations la réponse de GET /stations du parc
 * @return les lignes de comparaison, les deux sommes, et ok si chaque station de l'API a
 *         un point égal et qu'aucun point ne vise une station que l'API ne connaît pas
 */
export function comparerJaugeEtApi(jauge, stations) {
  const lignes = stations.map((s) => ({
    code: s.code, jauge: jauge[s.code] ?? null, api: s.velosDisponibles, horsService: s.horsService,
    ok: jauge[s.code] === s.velosDisponibles,
  }));
  const connus = new Set(stations.map((s) => s.code));
  const enTrop = Object.keys(jauge).filter((c) => !connus.has(c));
  const somme = (xs) => xs.reduce((n, x) => n + (x ?? 0), 0);
  return {
    lignes,
    enTrop,
    sommeJauge: somme(Object.values(jauge)),
    sommeApi: somme(stations.map((s) => s.velosDisponibles)),
    ok: lignes.length > 0 && lignes.every((l) => l.ok) && enTrop.length === 0,
  };
}

/**
 * Le code de sortie.
 *
 * @param lectures chaque lecture, avec sa comparaison et sa valeur attendue pour la station vidée
 * @param statutsOk vrai si chaque requête a reçu le statut attendu
 * @return 2 si une lecture n'a trouvé aucun point de la jauge, 1 si une comparaison, une
 *         valeur attendue ou un statut ne va pas, ou s'il y a une fuite, 0 sinon
 */
export function codeDeSortie(lectures, statutsOk, fuite = false) {
  if (lectures.length === 0 || lectures.some((l) => Object.keys(l.jauge).length === 0)) return 2;
  if (fuite) return 1;
  const attendus = lectures.every((l) => l.attendu === undefined || l.jauge[STATION_VIDEE] === l.attendu);
  return statutsOk && attendus && lectures.every((l) => l.comparaison.ok) ? 0 : 1;
}

/** Une lecture, mise en forme : une ligne par station, puis les sommes. */
export function formaterLecture(l) {
  const sortie = [`--- ${l.titre} ---`, '  station      jauge   API'];
  for (const x of l.comparaison.lignes) {
    sortie.push(`  ${x.code.padEnd(11)}  ${String(x.jauge ?? '-').padStart(5)}  ${String(x.api).padStart(4)}   `
      + `${x.ok ? 'OK' : 'ECHEC'}${x.horsService ? '   (hors service)' : ''}`);
  }
  for (const code of l.comparaison.enTrop) sortie.push(`  ECHEC  point pour une station inconnue de l'API : ${code}`);
  sortie.push(`  somme : jauge ${l.comparaison.sommeJauge}, API ${l.comparaison.sommeApi} ; `
    + `vélos en course depuis l'état de départ : ${l.enCourse}`);
  if (l.attendu !== undefined) {
    const lu = l.jauge[STATION_VIDEE];
    sortie.push(`  ${lu === l.attendu ? 'OK   ' : 'ECHEC'} ${STATION_VIDEE} vaut ${lu ?? '-'} (attendu ${l.attendu})`);
  }
  return sortie;
}

/** Les journaux du Collector depuis un instant ; stdout et stderr, où debug écrit. */
function journauxCollector(depuis) {
  return new Promise((resolve, reject) => {
    execFile('docker', ['logs', '--since', depuis, CONTENEUR], { maxBuffer: 64 * 1024 * 1024 },
      (erreur, stdout, stderr) => (erreur ? reject(erreur) : resolve(`${stdout}\n${stderr}`)));
  });
}

async function stationsDuParc() {
  const r = await appeler(`${URL_PARC}/stations`);
  if (r.statut !== 200 || !Array.isArray(r.corps)) throw new Error(`GET /stations du parc : ${r.statut}`);
  return r.corps;
}

async function principal() {
  const etat = etatRequis('normal', {
    parc: await portOccupe(SERVICES.parc.port),
    locations: await portOccupe(SERVICES.locations.port),
  });
  if (etat) {
    console.error(etat);
    process.exitCode = 2;
    return;
  }
  try {
    await journauxCollector(new Date().toISOString());
  } catch (e) {
    console.error(`journaux du Collector illisibles (${e.message.split('\n')[0]}) : `
      + 'docker compose -f observabilite/docker-compose.yml up -d');
    process.exitCode = 2;
    return;
  }

  const sortie = [`Jauge ${JAUGE} (bonus D3), lue dans les journaux de ${CONTENEUR}`,
    `exécution du ${new Date().toISOString()} ; chaque état tenu ${TENUE_MS / 1000} s `
      + `(export toutes les ${INTERVALLE_METRIQUES_MS / 1000} s)`, ''];
  const lectures = [];
  const statuts = [];
  let sommeDepart = null;

  //  On lit les journaux écrits depuis que l'état est atteint : tout point lu a été
  //  exporté après le dernier mouvement.
  async function lire(titre, depuis, attendu) {
    await dormir(TENUE_MS);
    const jauge = pointsDepuisDebug(await journauxCollector(depuis));
    const stations = await stationsDuParc();
    const comparaison = comparerJaugeEtApi(jauge, stations);
    sommeDepart ??= comparaison.sommeApi;
    const l = { titre, jauge, comparaison, attendu, enCourse: sommeDepart - comparaison.sommeApi };
    lectures.push(l);
    const lignes = formaterLecture(l);
    console.log(lignes.join('\n'));
    sortie.push(...lignes, '');
    return l;
  }

  function noter(texte, statut, attendu) {
    const ok = statut === attendu;
    statuts.push(ok);
    const ligne = `  ${ok ? 'OK   ' : 'ECHEC'} ${texte} : ${statut} (attendu ${attendu})`;
    console.log(ligne);
    sortie.push(ligne);
  }

  let depart;
  try {
    depart = await lire('état de départ', new Date().toISOString());
    const n = depart.comparaison.lignes.find((x) => x.code === STATION_VIDEE)?.api ?? 0;
    if (Object.keys(depart.jauge).length === 0) throw new Error('aucun point');

    const references = [];
    for (let i = 0; i < n; i += 1) {
      const r = await appeler(`${URL_LOCATIONS}/locations`, {
        methode: 'POST', corps: { codeStation: STATION_VIDEE, courriel: ADRESSE, motDePasse: SECRET },
      });
      noter(`ouverture ${i + 1} sur ${n} à ${STATION_VIDEE}`, r.statut, 201);
      if (r.corps?.reference) references.push(r.corps.reference);
    }
    sortie.push('');
    await lire(`${STATION_VIDEE} vidée (${references.length} location(s) ouverte(s))`, new Date().toISOString(), 0);

    const refus = await appeler(`${URL_LOCATIONS}/locations`, {
      methode: 'POST', corps: { codeStation: STATION_VIDEE, courriel: ADRESSE, motDePasse: SECRET },
    });
    noter(`une ouverture de plus à ${STATION_VIDEE}, refusée par le parc (aucun vélo)`, refus.statut, 409);

    for (const reference of references) {
      const r = await appeler(`${URL_LOCATIONS}/locations/${encodeURIComponent(reference)}/restitution`, {
        methode: 'POST', corps: { codeStation: STATION_VIDEE },
      });
      noter(`restitution de ${reference} à ${STATION_VIDEE}`, r.statut, 200);
    }
    sortie.push('');
    const attenduFinal = depart.jauge[STATION_VIDEE];
    await lire(`${STATION_VIDEE} remplie à nouveau`, new Date().toISOString(), attenduFinal);
  } catch (e) {
    if (lectures.length === 0 || Object.keys(lectures[0].jauge).length === 0) {
      console.error(`\naucun point de ${JAUGE} lu dans ${CONTENEUR} : le parc a-t-il été démarré avec --agent, `
        + 'et le Collector a-t-il son pipeline metrics ?');
    } else {
      console.error(`\ninterrompu : ${e.message}`);
    }
    process.exitCode = 2;
    return;
  }

  const texte = `${sortie.join('\n')}\n`;
  const sorties = fuites(texte);
  const code = codeDeSortie(lectures, statuts.every(Boolean), sorties.length > 0);
  if (sorties.length > 0) {
    console.error('ECHEC : la sortie contiendrait une donnée saisie ; rien n\'est écrit.');
  } else if (code !== 0) {
    console.log('\nECHEC : voir les lignes ECHEC ci-dessus. Rien n\'est écrit : les preuves précédentes sont gardées.');
  } else {
    fs.mkdirSync(DOSSIER_METRIQUES, { recursive: true });
    const fichier = path.join(DOSSIER_METRIQUES, 'disponibilites.txt');
    fs.writeFileSync(fichier, texte, 'utf8');
    console.log(`\nOK : la jauge suit le parc à chaque lecture. Sortie conservée dans `
      + `${path.relative(RACINE, fichier).split(path.sep).join('/')}.`);
  }
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
