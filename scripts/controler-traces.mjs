/**
 * Contrôle de bout en bout des traces (points de contrôle B1 et B2).
 *
 * <p>Procédure, depuis la racine (détaillée dans le README) :</p>
 *
 *     docker compose -f observabilite/docker-compose.yml up -d
 *     node scripts/demarrer.mjs parc --agent        (terminal 1)
 *     node scripts/demarrer.mjs locations --agent   (terminal 2)
 *     node resources/scenarios.mjs
 *     node scripts/controler-traces.mjs [--jaeger http://localhost:16686]
 *
 * <p>Il interroge l'API v3 de Jaeger sur la dernière heure et vérifie que les
 * deux services y sont connus sous nos noms, et que la restitution donne une
 * trace d'au moins 25 spans, sur deux services, avec les tracers du conteneur
 * web, du client HTTP, de Spring Data, d'Hibernate et de JDBC. Il imprime
 * ensuite l'inventaire des spans et le nombre de spans de chaque trace de
 * scénario.</p>
 *
 * <p>Étape B2 : il vérifie en plus nos spans manuels (consolidation de l'indice,
 * ouverture, restitution, vérification de l'abonné), leur parent, leurs attributs,
 * leurs statuts d'échec, leurs noms, et l'événement de refus du parc.</p>
 *
 * <p>Code de sortie : 0 si tout est conforme, 1 si un contrôle échoue,
 * 2 si Jaeger ne répond pas.</p>
 */
import { fileURLToPath } from 'node:url';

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
 *         evenements une liste de { nom, attributs }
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
            evenements: (s.events ?? []).map((e) => ({ nom: e.name, attributs: attributs(e.attributes) })),
          });
        }
      }
    }
  }
  return spans;
}

/** Retire les doublons : une même trace revient en interrogeant chacun des deux services. */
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
 * quand le navigateur émettra ses propres spans (B3), il aura un parent.</p>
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
  verifier('restitution : deux services traversés', servicesTrace.length === 2, servicesTrace.join(', ') || 'aucun');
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
 * comptées à part.</p>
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
    scenarios.push({
      traceId,
      operation: `${entree.service} ${entree.nom}`,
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

  let services;
  const reponses = [];
  try {
    services = (await lireJson(`${jaeger}/api/v3/services`)).services ?? [];
    //  Dernière heure ; le démarrage seul produit une quarantaine de traces,
    //  on en demande donc largement plus que les sept scénarios.
    const min = new Date(Date.now() - 3600_000).toISOString();
    const max = new Date(Date.now() + 60_000).toISOString();
    for (const nom of services.filter((s) => s === 'locations' || s === 'parc')) {
      reponses.push(await lireJson(
        `${jaeger}/api/v3/traces?query.service_name=${encodeURIComponent(nom)}` +
          `&query.start_time_min=${min}&query.start_time_max=${max}&query.num_traces=500`,
      ));
    }
  } catch (e) {
    console.error(`Jaeger injoignable sur ${jaeger} : ${e.message}`);
    console.error('La chaîne est-elle lancée ? docker compose -f observabilite/docker-compose.yml up -d');
    process.exitCode = 2;
    return;
  }

  const spans = dedoublonner(aplatir(reponses));
  const resultatsB1 = controler({ services, spans });
  const resultatsB2 = controlerB2(spans);
  const resultats = [...resultatsB1, ...resultatsB2];
  for (const r of resultats) {
    console.log(`  ${r.ok ? 'OK  ' : 'ECHEC'} ${r.libelle.padEnd(62)} ${r.ok ? '' : `obtenu : ${r.obtenu}`}`);
  }

  console.log('\nInventaire (tous les spans de la dernière heure) :');
  console.log(`  ${'service'.padEnd(10)} ${'tracer'.padEnd(36)} ${'genre'.padEnd(9)} opérations`);
  for (const l of inventaire(spans)) {
    console.log(`  ${l.service.padEnd(10)} ${l.tracer.padEnd(36)} ${l.genre.padEnd(9)} ${l.operations.join(', ')}`);
  }

  const { scenarios, bruit } = resumerTraces(spans);
  console.log(`\nTraces de requêtes (${scenarios.length}), sans le bruit de démarrage (${bruit} traces sans span SERVER) :`);
  for (const t of scenarios) {
    console.log(`  ${String(t.spans).padStart(3)} spans  ${t.services} service(s)  ${String(t.code).padEnd(3)}  ` +
      `${t.erreurs ? `${t.erreurs} en ERROR  ` : ''}${t.operation}`);
  }

  const echecs = resultats.filter((r) => !r.ok).length;
  console.log(echecs === 0
    ? `\nOK : traces conformes aux points de contrôle B1 et B2 (${resultatsB1.length} + ${resultatsB2.length} contrôles).`
    : `\nECHEC : ${echecs} contrôle(s). Les services ont-ils été démarrés avec --agent, et les scénarios rejoués ?`);
  process.exitCode = echecs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
