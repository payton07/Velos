/**
 * Contrôle de bout en bout des traces (points de contrôle B1, B2 et B3).
 *
 * <p>Procédure, depuis la racine (détaillée dans le README) :</p>
 *
 *     docker compose -f observabilite/docker-compose.yml up -d
 *     node scripts/demarrer.mjs parc --agent        (terminal 1)
 *     node scripts/demarrer.mjs locations --agent   (terminal 2)
 *     node resources/scenarios.mjs
 *     cd frontend && npm start                      (terminal 3)
 *     dans http://localhost:4200 : « Louer » sur une station, puis « Rendre »
 *     node scripts/controler-traces.mjs [--jaeger http://localhost:16686]
 *
 * <p>Il interroge l'API v3 de Jaeger sur la dernière heure et vérifie que les
 * deux services y sont connus sous nos noms, et que la restitution donne une
 * trace d'au moins 25 spans, qui traverse locations et parc, avec les tracers du conteneur
 * web, du client HTTP, de Spring Data, d'Hibernate et de JDBC. Il imprime
 * ensuite l'inventaire des spans, puis le TraceId et le nombre de spans de
 * chaque trace de scénario.</p>
 *
 * <p>Étape B2 : il vérifie en plus nos spans manuels (consolidation de l'indice,
 * ouverture, restitution, vérification de l'abonné), leur parent, leurs attributs,
 * leurs statuts d'échec, leurs noms, et l'événement de refus du parc.</p>
 *
 * <p>Étape B3 : il cherche la trace d'un geste « louer » ou « rendre » fait dans
 * le navigateur et vérifie qu'elle descend, sous un seul TraceId, du clic jusqu'à
 * une requête SQL du parc, à travers les trois services. Il imprime la chaîne des
 * spans de cette trace, avec leurs identifiants, aux deux frontières de processus.
 * Les scénarios Node ne passent pas par le navigateur : sans un vrai geste dans la
 * page, ces contrôles échouent, et le script dit quoi faire.</p>
 *
 * <p>Code de sortie : 0 si tout est conforme, 1 si un contrôle échoue,
 * 2 si Jaeger ne répond pas.</p>
 */
import { fileURLToPath } from 'node:url';

import { attendreStabilite } from './lib.mjs';

/** Les tracers que l'agent seul doit produire sur la restitution. */
export const TRACERS_ATTENDUS = [
  'io.opentelemetry.tomcat-10.0',
  'io.opentelemetry.java-http-client',
  'io.opentelemetry.spring-data-1.8',
  'io.opentelemetry.hibernate-6.0',
  'io.opentelemetry.jdbc',
];

/** Le span SERVER qui reçoit la restitution, côté locations. */
export const OPERATION_RESTITUTION = 'POST /locations/{reference}/restitution';

/** Seuil du point de contrôle : « une trentaine de spans ». */
export const SPANS_MINIMUM = 25;

/**
 * Jaeger rend le genre et le statut d'un span soit en clair
 * (`SPAN_KIND_SERVER`, `STATUS_CODE_ERROR`), soit sous leur forme numérique
 * OTLP. On ramène les deux à un nom court.
 */
const GENRES = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];
const STATUTS = ['UNSET', 'OK', 'ERROR'];

const nommer = (valeur, noms, prefixe) => {
  if (valeur === undefined || valeur === null || valeur === '') return noms === STATUTS ? 'UNSET' : 'UNSPECIFIED';
  if (typeof valeur === 'number') return noms[valeur] ?? String(valeur);
  return String(valeur).replace(prefixe, '');
};

/** Nanosecondes (chaîne OTLP) vers millisecondes, sans perdre la précision au passage. */
const enMs = (nano) => Number(BigInt(nano ?? 0) / 1000n) / 1000;

/** Valeur d'un attribut OTLP, quel que soit son type (stringValue, intValue...). */
const valeur = (v) => (v && typeof v === 'object' ? Object.values(v)[0] : v);

/** Liste d'attributs OTLP vers un objet clé → valeur. */
const attributs = (liste) => Object.fromEntries((liste ?? []).map((a) => [a.key, valeur(a.value)]));

/**
 * Aplatit une réponse de l'API v3 de Jaeger (ou une liste de réponses) en une
 * liste de spans.
 *
 * @return [{ traceId, spanId, parentSpanId, nom, genre, service, tracer,
 *           statut, message, debut, fin, attributs, evenements }], debut et fin
 *         en millisecondes, message la description du statut ('' sans elle),
 *         evenements une liste de { nom, instant, attributs }, instant en
 *         millisecondes sur la même base que debut et fin
 */
export function aplatir(reponseJaeger) {
  const lots = Array.isArray(reponseJaeger) ? reponseJaeger : [reponseJaeger];
  const spans = [];
  for (const lot of lots) {
    for (const rs of lot?.result?.resourceSpans ?? []) {
      const service = valeur((rs.resource?.attributes ?? [])
        .find((a) => a.key === 'service.name')?.value) ?? '?';
      for (const ss of rs.scopeSpans ?? []) {
        const tracer = ss.scope?.name ?? '?';
        for (const s of ss.spans ?? []) {
          spans.push({
            traceId: s.traceId,
            spanId: s.spanId,
            parentSpanId: s.parentSpanId || null,
            nom: s.name,
            genre: nommer(s.kind, GENRES, 'SPAN_KIND_'),
            service,
            tracer,
            statut: nommer(s.status?.code, STATUTS, 'STATUS_CODE_'),
            message: s.status?.message ?? '',
            debut: enMs(s.startTimeUnixNano),
            fin: enMs(s.endTimeUnixNano),
            attributs: attributs(s.attributes),
            evenements: (s.events ?? []).map((e) => ({
              nom: e.name, instant: enMs(e.timeUnixNano), attributs: attributs(e.attributes),
            })),
          });
        }
      }
    }
  }
  return spans;
}

/** Retire les doublons : une même trace revient en interrogeant chacun des services. */
export function dedoublonner(spans) {
  const vus = new Map();
  for (const s of spans) vus.set(`${s.traceId}/${s.spanId}`, s);
  return [...vus.values()];
}

/** Regroupe les spans par trace. */
export function parTrace(spans) {
  const traces = new Map();
  for (const s of spans) {
    if (!traces.has(s.traceId)) traces.set(s.traceId, []);
    traces.get(s.traceId).push(s);
  }
  return traces;
}

/**
 * Les spans de la trace de restitution la plus récente.
 *
 * <p>On cherche le span SERVER de locations nommé
 * `POST /locations/{reference}/restitution`, qu'il soit la racine ou non :
 * depuis B3, quand la restitution part du navigateur, il a un parent.</p>
 *
 * @return les spans de cette trace, ou [] s'il n'y en a pas
 */
export function traceRestitution(spans) {
  const candidats = spans
    .filter((s) => s.genre === 'SERVER' && s.service === 'locations' && s.nom === OPERATION_RESTITUTION)
    .sort((a, b) => b.debut - a.debut);
  if (!candidats.length) return [];
  return spans.filter((s) => s.traceId === candidats[0].traceId);
}

/**
 * Compare ce que Jaeger contient au point de contrôle B1.
 *
 * @param services la liste rendue par /api/v3/services
 * @param spans tous les spans aplatis de la fenêtre
 * @return la liste des contrôles, chacun { libelle, ok, obtenu }
 */
export function controler({ services, spans }) {
  const resultats = [];
  const verifier = (libelle, ok, obtenu) => resultats.push({ libelle, ok, obtenu });

  for (const nom of ['locations', 'parc']) {
    verifier(`Jaeger connaît le service « ${nom} »`, services.includes(nom), services.join(', ') || 'aucun');
  }

  const trace = traceRestitution(spans);
  verifier('une trace de restitution existe', trace.length > 0, trace.length ? trace[0].traceId : 'aucune');
  verifier(`restitution : au moins ${SPANS_MINIMUM} spans`, trace.length >= SPANS_MINIMUM, trace.length);
  const servicesTrace = [...new Set(trace.map((s) => s.service))].sort();
  //  Depuis B3, une restitution faite dans le navigateur traverse aussi le frontal :
  //  on exige les deux services dorsaux, sans interdire le troisième.
  verifier(
    'restitution : locations et parc traversés',
    servicesTrace.includes('locations') && servicesTrace.includes('parc'),
    servicesTrace.join(', ') || 'aucun',
  );
  const tracers = new Set(trace.map((s) => s.tracer));
  for (const t of TRACERS_ATTENDUS) {
    verifier(`restitution : tracer ${t}`, tracers.has(t), [...tracers].join(', ') || 'aucun');
  }
  return resultats;
}

/** Les six stations du parc : les seules valeurs admises pour `parc.station`. */
export const STATIONS = ['ST-ARCEAUX', 'ST-COMEDIE', 'ST-GARE', 'ST-MOSSON', 'ST-PEYROU', 'ST-TRIOLET'];

/** Un nom métier : des mots en minuscules séparés par des points, sans `/` ni majuscule. */
export const NOM_METIER = /^[a-z]+(\.[a-z_]+)+$/;

/** Le préfixe des tracers de notre code (les deux services et le frontal). */
export const PREFIXE_TRACERS = 'hai913i.tp3.';

/**
 * Compare nos spans manuels au point de contrôle B2.
 *
 * <p>Chaque contrôle cherche au moins un span conforme dans la fenêtre : les
 * scénarios en produisent un de chaque. Le parent et les enfants sont cherchés
 * dans la même trace, par leur identifiant.</p>
 *
 * @param spans tous les spans aplatis (et dédoublonnés) de la fenêtre
 * @return la liste des six contrôles, chacun { libelle, ok, obtenu }
 */
export function controlerB2(spans) {
  const resultats = [];
  const verifier = (libelle, ok, obtenu) => resultats.push({ libelle, ok, obtenu });
  const index = new Map(spans.map((s) => [`${s.traceId}/${s.spanId}`, s]));
  const parent = (s) => (s.parentSpanId ? index.get(`${s.traceId}/${s.parentSpanId}`) : undefined);
  const enfants = (s) => spans.filter((e) => e.traceId === s.traceId && e.parentSpanId === s.spanId);
  const nommes = (nom) => spans.filter((s) => s.nom === nom);
  const aEvenement = (s, nom) => (s.evenements ?? []).some((e) => e.nom === nom);
  const compte = (liste) => `${liste.length} trouvé(s)`;

  //  1. La consolidation (Q1), sous le SERVER du parc, avec la station et l'événement de lecture.
  const consolidations = nommes('parc.consolidation_indice');
  verifier(
    'B2 : parc.consolidation_indice sous GET indice-rotation, station, parc.velos_lus',
    consolidations.some((s) => {
      const p = parent(s);
      return p?.genre === 'SERVER' && p.nom === 'GET /stations/{code}/indice-rotation'
        && STATIONS.includes(s.attributs['parc.station']) && aEvenement(s, 'parc.velos_lus');
    }),
    compte(consolidations),
  );

  //  2. L'ouverture, sous le SERVER POST /locations, avec ses étapes pour enfants.
  const ouvertures = nommes('location.ouverture');
  verifier(
    'B2 : location.ouverture sous POST /locations, enfants abonne.verification et CLIENT',
    ouvertures.some((s) => {
      const p = parent(s);
      const e = enfants(s);
      return p?.genre === 'SERVER' && p.nom === 'POST /locations'
        && e.some((x) => x.nom === 'abonne.verification') && e.some((x) => x.genre === 'CLIENT');
    }),
    compte(ouvertures),
  );

  //  3. La restitution (Q3), avec sa durée et son montant.
  const restitutions = nommes('location.restitution');
  verifier(
    'B2 : location.restitution avec location.montant et location.duree_minutes',
    restitutions.some((s) => s.attributs['location.montant'] !== undefined
      && s.attributs['location.duree_minutes'] !== undefined),
    compte(restitutions),
  );

  //  4. Les échecs (Q2) : le refus du parc (scénario 3) et l'abonné refusé (scénario 5).
  const enErreur = (motif) => ouvertures.filter((s) => s.statut === 'ERROR' && s.message === motif);
  const refusParc = enErreur('mouvement_refuse');
  const refusAbonne = enErreur('abonne_refuse').filter((s) =>
    enfants(s).some((e) => e.nom === 'abonne.verification' && e.statut === 'ERROR'));
  verifier(
    'B2 : ouverture en ERROR mouvement_refuse, et abonne_refuse avec sa vérification',
    refusParc.length > 0 && refusAbonne.length > 0,
    `mouvement_refuse : ${refusParc.length}, abonne_refuse : ${refusAbonne.length}`,
  );

  //  5. Nos spans portent un nom métier, jamais une route.
  const notres = spans.filter((s) => s.tracer.startsWith(PREFIXE_TRACERS));
  const malNommes = [...new Set(notres.filter((s) => !NOM_METIER.test(s.nom)).map((s) => s.nom))];
  verifier(
    `B2 : les spans des tracers ${PREFIXE_TRACERS}* ont un nom métier`,
    notres.length > 0 && malNommes.length === 0,
    notres.length ? malNommes.join(', ') : 'aucun span de nos tracers',
  );

  //  6. Le motif précis du parc, en événement sur le SERVER du retrait.
  const retraits = spans.filter((s) => s.genre === 'SERVER' && s.nom === 'POST /stations/{code}/retrait');
  verifier(
    'B2 : parc.mouvement_refuse sur un SERVER POST /stations/{code}/retrait',
    retraits.some((s) => aEvenement(s, 'parc.mouvement_refuse')),
    `${retraits.length} retrait(s), aucun ne porte l'événement`,
  );
  return resultats;
}

/** Le nom de service du frontal dans Jaeger (configuration.ts du frontal). */
export const SERVICE_FRONTAL = 'velos-frontend';

/** Les gestes dont la trace doit descendre jusqu'au SQL du parc : ils appellent le parc. */
export const GESTES_B3 = ['geste.louer', 'geste.rendre'];

/** Le tracer des requêtes SQL, côté agent. */
const TRACER_JDBC = 'io.opentelemetry.jdbc';

/**
 * La trace de bout en bout la plus récente : celle d'un geste « louer » ou
 * « rendre » du navigateur, réussi, racine de sa trace, qui traverse les trois
 * services. On écarte les gestes en ERROR : un « louer » refusé par le parc
 * traverse bien les trois services, mais s'arrête avant de recharger la page.
 *
 * @return { geste, spans } (spans : toute la trace), ou null s'il n'y en a pas
 */
export function traceDeBoutEnBout(spans) {
  const gestes = spans
    .filter((s) => s.service === SERVICE_FRONTAL && GESTES_B3.includes(s.nom) && !s.parentSpanId)
    .filter((s) => s.statut !== 'ERROR')
    .sort((a, b) => b.debut - a.debut);
  for (const geste of gestes) {
    const lot = spans.filter((s) => s.traceId === geste.traceId);
    const services = new Set(lot.map((s) => s.service));
    if (services.has(SERVICE_FRONTAL) && services.has('locations') && services.has('parc')) {
      return { geste, spans: lot };
    }
  }
  return null;
}

/**
 * Les gestes louer ou rendre plus récents que la trace retenue, dont la trace
 * ne traverse pas les trois services : une propagation cassée depuis le dernier
 * geste réussi. Le contrôle ne les fait pas échouer, mais on les signale.
 *
 * @param bout la trace rendue par traceDeBoutEnBout, ou null
 * @return les spans de ces gestes, du plus récent au plus ancien
 */
export function gestesCoupes(spans, bout) {
  const depuis = bout ? bout.geste.debut : -Infinity;
  return spans
    .filter((s) => s.service === SERVICE_FRONTAL && GESTES_B3.includes(s.nom) && !s.parentSpanId)
    .filter((g) => g.debut > depuis)
    .filter((g) => {
      const services = new Set(spans.filter((s) => s.traceId === g.traceId).map((s) => s.service));
      return !(services.has('locations') && services.has('parc'));
    })
    .sort((a, b) => b.debut - a.debut);
}

/** Les liens d'une trace : le parent d'un span, cherché par son identifiant. */
function liens(lot) {
  const parId = new Map(lot.map((s) => [s.spanId, s]));
  return (s) => (s?.parentSpanId ? parId.get(s.parentSpanId) : undefined);
}

/** Le premier span SERVER de locations dans la trace : l'entrée dans le service dorsal. */
function entreeLocations(lot) {
  return lot.filter((s) => s.service === 'locations' && s.genre === 'SERVER').sort((a, b) => a.debut - b.debut)[0];
}

/**
 * La chaîne des spans d'une trace de bout en bout, du geste jusqu'à la première
 * requête SQL du parc qui descend de l'entrée dans les locations.
 *
 * @return les spans de la racine à la requête SQL, ou [] si la chaîne est rompue
 */
export function chaineB3({ spans: lot }) {
  const parent = liens(lot);
  const entree = entreeLocations(lot);
  if (!entree) return [];
  const remonter = (s) => {
    const chemin = [];
    for (let courant = s; courant; courant = parent(courant)) chemin.unshift(courant);
    return chemin;
  };
  const sql = lot
    .filter((s) => s.service === 'parc' && s.tracer === TRACER_JDBC)
    .sort((a, b) => a.debut - b.debut)
    .map(remonter)
    .find((chemin) => chemin.includes(entree) && !chemin[0].parentSpanId);
  return sql ?? [];
}

/**
 * Compare la trace de bout en bout au point de contrôle B3.
 *
 * <p>Les six contrôles sont toujours rendus, même sans trace : sans geste fait
 * dans le navigateur, ils échouent tous sauf, éventuellement, le premier.</p>
 *
 * @param services la liste rendue par /api/v3/services
 * @param spans tous les spans aplatis (et dédoublonnés) de la fenêtre
 * @return la liste des six contrôles, chacun { libelle, ok, obtenu }
 */
export function controlerB3({ services, spans }) {
  const resultats = [];
  const verifier = (libelle, ok, obtenu) => resultats.push({ libelle, ok, obtenu });
  const sansTrace = 'aucune trace de bout en bout';

  //  1. Le frontal exporte sous son propre nom.
  verifier(`B3 : Jaeger connaît le service « ${SERVICE_FRONTAL} »`, services.includes(SERVICE_FRONTAL),
    services.join(', ') || 'aucun');

  //  2. Un seul TraceId du clic au parc.
  const trace = traceDeBoutEnBout(spans);
  verifier('B3 : une trace partie d\'un geste louer ou rendre traverse les trois services', trace !== null,
    trace ? trace.geste.traceId : 'aucune');
  const lot = trace?.spans ?? [];
  const idGeste = trace?.geste.spanId;
  const parent = liens(lot);

  //  3. Frontière 1 : le parent du premier span des locations est une requête du navigateur.
  const entree = entreeLocations(lot);
  const p1 = parent(entree);
  verifier('B3 : frontière 1, le premier SERVER de locations a pour parent un CLIENT du geste',
    p1?.service === SERVICE_FRONTAL && p1.genre === 'CLIENT' && p1.parentSpanId === idGeste,
    !trace ? sansTrace : p1 ? `${p1.service} ${p1.genre} ${p1.nom}` : `parent ${entree?.parentSpanId ?? 'absent'} hors de la trace`);

  //  4. Frontière 2 : un span du parc a pour parent une requête des locations.
  const serveursParc = lot.filter((s) => s.service === 'parc' && s.genre === 'SERVER');
  verifier('B3 : frontière 2, un SERVER du parc a pour parent un CLIENT de locations',
    serveursParc.some((s) => parent(s)?.service === 'locations' && parent(s).genre === 'CLIENT'),
    trace ? `${serveursParc.length} SERVER du parc, aucun sous un CLIENT de locations` : sansTrace);

  //  5. Jusqu'au SQL.
  const sql = lot.filter((s) => s.service === 'parc' && s.tracer === TRACER_JDBC);
  verifier('B3 : la trace descend jusqu\'à une requête SQL du parc', sql.length > 0,
    trace ? `${sql.length} span(s) ${TRACER_JDBC} du parc` : sansTrace);

  //  6. Le contexte du geste survit aux await : toutes ses requêtes en sont les enfants.
  //  Une requête qui l'a perdu ouvre une autre trace : elle manque alors au compte.
  const requetes = lot.filter((s) => s.service === SERVICE_FRONTAL && s.genre === 'CLIENT');
  const horsGeste = requetes.filter((s) => s.parentSpanId !== idGeste);
  verifier('B3 : les requêtes du geste (au moins trois) sont toutes enfants du geste',
    requetes.length >= 3 && horsGeste.length === 0,
    trace ? `${requetes.length} requête(s) sur au moins 3 attendues, dont ${horsGeste.length} hors du geste` : sansTrace);
  return resultats;
}

/** Raccourcit les noms de classes qualifiés : hai913i.tp3.parc.domaine.Velo devient Velo. */
export const raccourcir = (nom) => nom.replace(/\b(?:[a-z_$][\w$]*\.)+([A-Z][\w$]*)/g, '$1');

/**
 * Inventaire des spans : une ligne par service, tracer et genre, avec les noms
 * d'opérations distincts (triés).
 *
 * @return [{ service, tracer, genre, operations: [..] }], triées
 */
export function inventaire(spans) {
  const lignes = new Map();
  for (const s of spans) {
    const cle = `${s.service}|${s.tracer}|${s.genre}`;
    if (!lignes.has(cle)) lignes.set(cle, { service: s.service, tracer: s.tracer, genre: s.genre, operations: new Set() });
    lignes.get(cle).operations.add(raccourcir(s.nom));
  }
  return [...lignes.values()]
    .map((l) => ({ ...l, operations: [...l.operations].sort() }))
    .sort((a, b) => `${a.service}|${a.tracer}|${a.genre}`.localeCompare(`${b.service}|${b.tracer}|${b.genre}`));
}

/**
 * Résumé des traces de scénario, dans l'ordre chronologique.
 *
 * <p>Les traces sans span SERVER sont le bruit de démarrage (création des
 * tables, données initiales) : elles ne répondent à aucune requête et sont
 * comptées à part. Quand la trace part d'un geste du navigateur (B3), l'opération
 * commence par le nom du geste.</p>
 *
 * @return { scenarios: [{ traceId, operation, code, spans, services, erreurs }], bruit }
 */
export function resumerTraces(spans) {
  const scenarios = [];
  let bruit = 0;
  for (const [traceId, lot] of parTrace(spans)) {
    const serveurs = lot.filter((s) => s.genre === 'SERVER').sort((a, b) => a.debut - b.debut);
    if (!serveurs.length) {
      bruit += 1;
      continue;
    }
    const entree = serveurs[0];
    const geste = lot.find((s) => s.service === SERVICE_FRONTAL && !s.parentSpanId);
    scenarios.push({
      traceId,
      operation: `${geste ? `${geste.nom} > ` : ''}${entree.service} ${entree.nom}`,
      code: entree.attributs?.['http.response.status_code'] ?? '',
      spans: lot.length,
      services: new Set(lot.map((s) => s.service)).size,
      erreurs: lot.filter((s) => s.statut === 'ERROR').length,
      debut: entree.debut,
    });
  }
  scenarios.sort((a, b) => a.debut - b.debut);
  return { scenarios, bruit };
}

async function lireJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Jaeger a répondu ${r.status} pour ${url}`);
  return r.json();
}

async function principal() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--jaeger');
  const jaeger = i !== -1 && args[i + 1] ? args[i + 1] : 'http://localhost:16686';

  let services = [];
  let spans;
  //  Une lecture de Jaeger : les services connus, puis les spans de la dernière heure.
  //  Le démarrage seul produit une quarantaine de traces : on en demande donc largement
  //  plus que les sept scénarios.
  const lire = async () => {
    services = (await lireJson(`${jaeger}/api/v3/services`)).services ?? [];
    const min = new Date(Date.now() - 3600_000).toISOString();
    const max = new Date(Date.now() + 60_000).toISOString();
    const reponses = [];
    for (const nom of services.filter((s) => ['locations', 'parc', SERVICE_FRONTAL].includes(s))) {
      reponses.push(await lireJson(
        `${jaeger}/api/v3/traces?query.service_name=${encodeURIComponent(nom)}` +
          `&query.start_time_min=${min}&query.start_time_max=${max}&query.num_traces=500`,
      ));
    }
    return dedoublonner(aplatir(reponses));
  };
  try {
    //  Lancé juste après les scénarios, Jaeger n'a pas encore tous leurs spans (ils arrivent
    //  par lots) : on relit toutes les 500 ms, au plus 10 s, jusqu'à ce que le nombre de
    //  spans ne bouge plus. Une panne de Jaeger, elle, s'arrête à la première lecture.
    spans = await attendreStabilite(lire);
  } catch (e) {
    console.error(`Jaeger injoignable sur ${jaeger} : ${e.message}`);
    console.error('La chaîne est-elle lancée ? docker compose -f observabilite/docker-compose.yml up -d');
    process.exitCode = 2;
    return;
  }

  const resultatsB1 = controler({ services, spans });
  const resultatsB2 = controlerB2(spans);
  const resultatsB3 = controlerB3({ services, spans });
  const resultats = [...resultatsB1, ...resultatsB2, ...resultatsB3];
  for (const r of resultats) {
    console.log(`  ${r.ok ? 'OK  ' : 'ECHEC'} ${r.libelle.padEnd(62)} ${r.ok ? '' : `obtenu : ${r.obtenu}`}`);
  }

  const bout = traceDeBoutEnBout(spans);
  if (bout) {
    console.log(`\nTrace de bout en bout (B3) : ${bout.geste.traceId}, ${bout.spans.length} spans ` +
      `(${[SERVICE_FRONTAL, 'locations', 'parc'].map((n) => `${n} ${bout.spans.filter((s) => s.service === n).length}`).join(', ')})`);
    let precedent = null;
    for (const s of chaineB3(bout)) {
      const frontiere = precedent && precedent.service !== s.service ? '   <- frontière de processus' : '';
      console.log(`  ${s.service.padEnd(14)} ${s.genre.padEnd(8)} ${s.spanId}  parent ${(s.parentSpanId ?? '-').padEnd(16)}  ` +
        `${raccourcir(s.nom)}${frontiere}`);
      precedent = s;
    }
  } else {
    console.log('\nB3 : aucune trace partie d\'un geste du navigateur ne traverse les trois services.');
    console.log('Les scénarios Node ne passent pas par le navigateur. Lancer le frontal (cd frontend && npm start),');
    console.log('ouvrir http://localhost:4200, cliquer « Louer » sur une station puis « Rendre », et relancer ce contrôle.');
  }
  const coupes = gestesCoupes(spans, bout);
  if (coupes.length > 0) {
    console.log(`\nAttention : ${coupes.length} geste(s) plus récent(s) que la trace retenue ne traversent pas les trois services ` +
      '(propagation cassée ?) :');
    for (const g of coupes) console.log(`  ${g.nom}  ${g.traceId}`);
  }

  console.log('\nInventaire (tous les spans de la dernière heure) :');
  console.log(`  ${'service'.padEnd(14)} ${'tracer'.padEnd(44)} ${'genre'.padEnd(9)} opérations`);
  for (const l of inventaire(spans)) {
    console.log(`  ${l.service.padEnd(14)} ${l.tracer.padEnd(44)} ${l.genre.padEnd(9)} ${l.operations.join(', ')}`);
  }

  const { scenarios, bruit } = resumerTraces(spans);
  console.log(`\nTraces de requêtes (${scenarios.length}), sans le bruit de démarrage (${bruit} traces sans span SERVER) :`);
  for (const t of scenarios) {
    //  Le TraceId en tête : c'est la seule sortie qui donne celui de chacun des sept scénarios fournis.
    console.log(`  ${t.traceId}  ${String(t.spans).padStart(3)} spans  ${t.services} service(s)  ${String(t.code).padEnd(3)}  ` +
      `${t.erreurs ? `${t.erreurs} en ERROR  ` : ''}${t.operation}`);
  }

  const echecs = resultats.filter((r) => !r.ok).length;
  console.log(echecs === 0
    ? `\nOK : traces conformes aux points de contrôle B1, B2 et B3 ` +
      `(${resultatsB1.length} + ${resultatsB2.length} + ${resultatsB3.length} contrôles).`
    : `\nECHEC : ${echecs} contrôle(s). Les services ont-ils été démarrés avec --agent, les scénarios rejoués, ` +
      'et un geste fait dans le navigateur ?');
  process.exitCode = echecs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
