/**
 * Diagnostic de la lenteur et de l'échec (étape C2).
 *
 * <p>On joue des requêtes dont on connaît la réponse attendue, on retrouve leur trace
 * dans Jaeger et leurs lignes dans les deux journaux, puis on calcule, à partir des seuls
 * nombres de la télémétrie, deux conclusions :</p>
 *
 * <ul>
 *   <li>lenteur (Q1) : où passe le temps du rapport. Pour chaque span, son temps propre
 *       (sa durée moins celle de ses enfants), puis la répartition par service et par
 *       couche, les opérations qui cumulent 80 % du temps, la décomposition de
 *       parc.consolidation_indice autour de son événement parc.velos_lus, et ce qu'aurait
 *       vu l'agent seul, sans nos spans manuels ;</li>
 *   <li>échec (Q2) : quel service est à l'origine d'un refus. On le lit dans la trace
 *       (le span en ERROR le plus profond), on le lit dans le journal
 *       (location.service_en_cause), et on vérifie que les deux disent la même chose,
 *       ligne et span appariés par leur TraceId et leur SpanId.</li>
 * </ul>
 *
 * <p>Procédure : README, § 7, « Diagnostiquer la lenteur et l'échec ». Les deux services
 * démarrés avec --agent, la chaîne lancée :</p>
 *
 *     node scripts/diagnostiquer.mjs [--avec-409] [--jaeger http://localhost:16686]
 *     node scripts/diagnostiquer.mjs --trace <traceId>
 *     node scripts/diagnostiquer.mjs --fichier preuves/diagnostics/traces/<traceId>.json
 *
 * <p>Sans option, il joue deux rapports (ST-COMEDIE et ST-MOSSON, qui n'ont pas le même
 * nombre de vélos) puis deux ouvertures refusées (ST-PEYROU, 503 du parc, et un mauvais
 * mot de passe, 401 des locations) ; --avec-409 ajoute une ouverture à ST-GARE, sans vélo.
 * Chaque vélo est rendu à sa station de départ : on peut le rejouer sur les mêmes services.
 * Les sorties sont écrites dans preuves/diagnostics/ (lenteur.txt, echec.txt et la
 * réponse de Jaeger pour chaque trace analysée), remplacées à chaque exécution. Avec
 * --trace ou --fichier, il ne joue rien et n'écrit rien : il analyse une trace déjà
 * enregistrée.</p>
 *
 * <p>Rien de ce qu'on écrit ne contient le corps d'une requête, le message d'une
 * exception ni sa pile : on ne recopie que les attributs du métier, et la réponse de
 * Jaeger est conservée sans les attributs exception.message et exception.stacktrace.</p>
 *
 * <p>Code de sortie : 0 si les deux conclusions sont établies, 1 sinon, 2 si les services
 * ne sont pas démarrés, si Jaeger ne répond pas, ou s'il n'a la trace d'aucune requête
 * (les preuves conservées ne sont alors pas remplacées).</p>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RACINE, SERVICES, URL_LOCATIONS, appeler, fichierJournal, portOccupe } from './lib.mjs';
import { PREFIXE_TRACERS, aplatir, dedoublonner, parTrace, raccourcir } from './controler-traces.mjs';
import { lireLignes } from './controler-journaux.mjs';
import { apparier, identifiee } from './controler-correlation.mjs';
import {
  CONSOLIDATION, PART_MINIMUM, REQUETES, ROUTES, chercherTraces, codeDeSortie, etatRequis, traceDuPas,
} from './scenarios-ajoutes.mjs';
import { ADRESSE, fuites } from './requetes-hostiles.mjs';

export { codeDeSortie };

/** Le dossier où l'on conserve les diagnostics ; il n'est pas versionné. */
export const DOSSIER_DIAGNOSTICS = path.join(RACINE, 'preuves', 'diagnostics');

/** L'événement qui marque, dans la consolidation, la fin de la lecture en base. */
export const VELOS_LUS = 'parc.velos_lus';

/** Part maximale du rapport passée dans les lectures en base pour que la lenteur soit établie. */
export const PART_BASE_MAXIMUM = 0.05;

/** Écart admis entre la somme des temps propres et la durée de la racine, en millisecondes. */
export const ECART_SOMME_MAXIMUM = 1;

/** Écart relatif admis entre les consolidations de deux rapports pour dire qu'elles ne dépendent pas du volume lu. */
export const ECART_APRES_MAXIMUM = 0.1;

/** Les couches d'un span, déduites du tracer (le scope OTLP) qui l'a produit. */
export const COUCHES = {
  http: 'HTTP serveur (contrôleur compris)',
  client: 'client HTTP',
  depot: 'dépôt Spring Data',
  orm: 'ORM Hibernate',
  sql: 'SQL JDBC',
  metier: 'métier (span manuel)',
  autre: 'autre',
};

/** Les couches qui lisent ou écrivent en base : leur temps est celui des « lectures en base ». */
const COUCHES_BASE = [COUCHES.depot, COUCHES.orm, COUCHES.sql];

/**
 * La couche d'un span.
 *
 * <p>Les tracers de l'agent portent le nom de leur instrumentation
 * (io.opentelemetry.tomcat-10.0, io.opentelemetry.spring-data-1.8...). Les spans de
 * Spring MVC ne sont pas émis : le temps du contrôleur est donc dans le temps propre du
 * span SERVER de Tomcat. Nos spans manuels viennent des tracers hai913i.tp3.* et de
 * l'instrumentation des annotations (@WithSpan).</p>
 */
export function coucheDe(span) {
  const tracer = span.tracer ?? '';
  if (tracer.startsWith('io.opentelemetry.tomcat')) return COUCHES.http;
  if (tracer.startsWith('io.opentelemetry.java-http-client')) return COUCHES.client;
  if (tracer.startsWith('io.opentelemetry.spring-data')) return COUCHES.depot;
  if (tracer.startsWith('io.opentelemetry.hibernate')) return COUCHES.orm;
  if (tracer === 'io.opentelemetry.jdbc') return COUCHES.sql;
  if (tracer.startsWith(PREFIXE_TRACERS) || tracer.includes('instrumentation-annotations')) return COUCHES.metier;
  return COUCHES.autre;
}

const duree = (s) => s.fin - s.debut;

/** Les enfants directs d'un span, dans la même trace. */
const enfantsDe = (lot, s) => lot.filter((e) => e.traceId === s.traceId && e.parentSpanId === s.spanId);

/**
 * Le temps propre de chaque span : sa durée moins l'union des intervalles de ses
 * enfants, chacun rogné aux bornes du parent. L'union compte une seule fois deux
 * enfants qui se chevauchent ; le rognage ignore la part d'un enfant qui déborde.
 * Le résultat n'est jamais négatif.
 *
 * @return Map spanId vers millisecondes
 */
export function tempsPropre(lot) {
  const propres = new Map();
  for (const s of lot) {
    const morceaux = enfantsDe(lot, s)
      .map((e) => [Math.max(e.debut, s.debut), Math.min(e.fin, s.fin)])
      .filter(([a, b]) => b > a)
      .sort((x, y) => x[0] - y[0]);
    let couvert = 0;
    let jusqua = -Infinity;
    for (const [a, b] of morceaux) {
      if (b <= jusqua) continue;
      couvert += b - Math.max(a, jusqua);
      jusqua = b;
    }
    propres.set(s.spanId, Math.max(0, duree(s) - couvert));
  }
  return propres;
}

/** La racine du diagnostic : le premier span SERVER du service des locations. */
export function racineDe(lot) {
  return lot.filter((s) => s.service === 'locations' && s.genre === 'SERVER').sort((a, b) => a.debut - b.debut)[0] ?? null;
}

/** La racine et tous ses descendants. */
function sousArbre(lot, racine) {
  const garde = [racine];
  for (let i = 0; i < garde.length; i += 1) garde.push(...enfantsDe(lot, garde[i]));
  return garde;
}

/**
 * La répartition du temps de la racine par service et par couche : la somme des temps
 * propres des spans de son sous-arbre. Sans enfants qui se chevauchent ni débordent, la
 * somme vaut la durée de la racine ; l'écart est rendu pour qu'on le vérifie.
 *
 * @return { racine, total, lignes: [{ service, couche, ms, part, spans }], somme, ecart }, ou null sans racine
 */
export function repartition(lot) {
  const racine = racineDe(lot);
  if (!racine) return null;
  const propres = tempsPropre(lot);
  const total = duree(racine);
  const groupes = new Map();
  for (const s of sousArbre(lot, racine)) {
    const cle = `${s.service}|${coucheDe(s)}`;
    if (!groupes.has(cle)) groupes.set(cle, { service: s.service, couche: coucheDe(s), ms: 0, spans: 0 });
    const g = groupes.get(cle);
    g.ms += propres.get(s.spanId);
    g.spans += 1;
  }
  const lignes = [...groupes.values()]
    .map((g) => ({ ...g, part: total > 0 ? g.ms / total : 0 }))
    .sort((a, b) => b.ms - a.ms);
  const somme = lignes.reduce((t, l) => t + l.ms, 0);
  return { racine, total, lignes, somme, ecart: somme - total };
}

/** La part de la racine passée dans les lectures en base (dépôt, ORM et SQL), dans les deux services. */
export function partBase(rep) {
  if (!rep || rep.total <= 0) return 0;
  return rep.lignes.filter((l) => COUCHES_BASE.includes(l.couche)).reduce((t, l) => t + l.ms, 0) / rep.total;
}

/**
 * Les opérations dominantes : les spans du sous-arbre de la racine, par temps propre
 * décroissant, jusqu'à cumuler la part demandée de la racine.
 *
 * @return [{ spanId, nom, service, genre, couche, propre, part, cumul }]
 */
export function operationsDominantes(lot, seuil = PART_MINIMUM) {
  const racine = racineDe(lot);
  if (!racine || duree(racine) <= 0) return [];
  const propres = tempsPropre(lot);
  const total = duree(racine);
  const tries = sousArbre(lot, racine).sort((a, b) => propres.get(b.spanId) - propres.get(a.spanId));
  const retenus = [];
  let cumul = 0;
  for (const s of tries) {
    if (cumul >= seuil) break;
    const part = propres.get(s.spanId) / total;
    cumul += part;
    retenus.push({
      spanId: s.spanId, nom: s.nom, service: s.service, genre: s.genre, couche: coucheDe(s),
      propre: propres.get(s.spanId), part, cumul,
    });
  }
  return retenus;
}

/**
 * La consolidation, découpée par son événement parc.velos_lus : la lecture (du début du
 * span à l'événement), ce qui suit (de l'événement à la fin), le temps de ses enfants
 * (les lectures en base) et le nombre d'enfants qui se terminent après l'événement : un
 * enfant à cheval sur l'événement compte, puisqu'une partie de son temps est après.
 *
 * @return { spanId, station, total, lecture, apres, sql, enfants, enfantsApres, velosConsolides },
 *         ou null sans span de consolidation ou sans son événement
 */
export function decomposerConsolidation(lot) {
  const c = lot.find((s) => s.nom === CONSOLIDATION);
  const evenement = c?.evenements.find((e) => e.nom === VELOS_LUS);
  if (!c || evenement?.instant === undefined) return null;
  const enfants = enfantsDe(lot, c);
  const velos = c.attributs['parc.velos_consolides'] ?? evenement.attributs['parc.velos_consolides'];
  return {
    spanId: c.spanId,
    station: c.attributs['parc.station'] ?? null,
    total: duree(c),
    lecture: evenement.instant - c.debut,
    apres: c.fin - evenement.instant,
    sql: enfants.reduce((t, e) => t + duree(e), 0),
    enfants: enfants.length,
    enfantsApres: enfants.filter((e) => e.fin > evenement.instant).length,
    velosConsolides: velos === undefined ? null : Number(velos),
  };
}

/**
 * Ce qu'aurait vu l'agent seul : on retire nos spans manuels et on rattache leurs
 * enfants au plus proche ancêtre qui reste. Un parent absent de la trace (le navigateur,
 * par exemple) est gardé tel quel, y compris quand on l'atteint en remontant au-dessus
 * d'un span manuel retiré.
 *
 * @return { spans, retires, repartition, dominantes }
 */
export function vueAgentSeul(lot) {
  const manuel = (s) => coucheDe(s) === COUCHES.metier;
  const parId = new Map(lot.map((s) => [s.spanId, s]));
  //  On remonte tant que le parent est un span manuel de la trace ; on s'arrête sur un parent
  //  gardé, ou sur un identifiant absent de la trace, qu'on garde alors tel quel.
  const ancetre = (s) => {
    let parent = s.parentSpanId;
    while (parId.has(parent) && manuel(parId.get(parent))) parent = parId.get(parent).parentSpanId;
    return parent ?? null;
  };
  const spans = lot.filter((s) => !manuel(s)).map((s) => ({ ...s, parentSpanId: ancetre(s) }));
  return {
    spans,
    retires: lot.length - spans.length,
    repartition: repartition(spans),
    dominantes: operationsDominantes(spans),
  };
}

/** Le service qu'un span CLIENT appelait, d'après son port (ou son adresse). */
function serviceAppele(client) {
  const port = Number(client.attributs['server.port']);
  const connu = Object.entries(SERVICES).find(([, s]) => s.port === port);
  return connu ? connu[0] : String(client.attributs['server.address'] ?? 'inconnu');
}

/** Les motifs des événements parc.mouvement_refuse d'un span, pour la raison. */
const motifsRefus = (s) => s.evenements.filter((e) => e.nom === 'parc.mouvement_refuse')
  .map((e) => e.attributs['parc.motif']).filter(Boolean);

/** Un span résumé, sans ses attributs : ce qu'on imprime d'une origine. */
const resume = (s) => ({ spanId: s.spanId, nom: s.nom, service: s.service, genre: s.genre, statut: s.statut });

/**
 * Le service à l'origine d'un échec, lu dans la seule trace.
 *
 * <p>On part du span en ERROR le plus profond qui n'a aucun descendant en ERROR (le plus
 * tôt s'il y en a plusieurs). Si c'est un CLIENT et qu'un SERVER d'un autre service en
 * est l'enfant, l'origine est ce service : c'est le cas d'un 409, où le SERVER du parc
 * reste UNSET (un 4xx est l'erreur de l'appelant) mais porte l'événement
 * parc.mouvement_refuse. Un CLIENT sans SERVER enfant n'a pas été reçu : l'origine est le
 * service appelé, injoignable. Sinon, c'est le service du span.</p>
 *
 * @return { service, span, raison, injoignable }, ou null si aucun span n'est en ERROR
 */
export function origineEchec(lot) {
  const erreurs = lot.filter((s) => s.statut === 'ERROR');
  if (erreurs.length === 0) return null;
  const parId = new Map(lot.map((s) => [s.spanId, s]));
  const profondeur = (s) => {
    let n = 0;
    for (let p = parId.get(s.parentSpanId); p; p = parId.get(p.parentSpanId)) n += 1;
    return n;
  };
  const descendErreur = (s) => enfantsDe(lot, s).some((e) => e.statut === 'ERROR' || descendErreur(e));
  const [span] = erreurs.filter((s) => !descendErreur(s))
    .sort((a, b) => profondeur(b) - profondeur(a) || a.debut - b.debut);
  const type = span.attributs['error.type'] ? ` (error.type ${span.attributs['error.type']})` : '';
  const evenements = span.evenements.length ? `, événement(s) ${span.evenements.map((e) => e.nom).join(', ')}` : '';

  if (span.genre === 'CLIENT') {
    const serveur = enfantsDe(lot, span).find((e) => e.genre === 'SERVER' && e.service !== span.service);
    if (serveur) {
      const motifs = motifsRefus(serveur);
      return {
        service: serveur.service,
        span: resume(span),
        injoignable: false,
        raison: `le span CLIENT ${span.nom} de ${span.service} est en ERROR${type}, sans descendant en ERROR ; `
          + `le span SERVER ${serveur.nom} de ${serveur.service} qui l'a reçu est ${serveur.statut}`
          + (motifs.length ? ` et porte l'événement parc.mouvement_refuse (motif ${motifs.join(', ')}) : ${serveur.service} a refusé`
            : ` : la réponse vient de ${serveur.service}`),
      };
    }
    const appele = serviceAppele(span);
    return {
      service: appele,
      span: resume(span),
      injoignable: true,
      raison: `le span CLIENT ${span.nom} de ${span.service} est en ERROR${type} et n'a aucun SERVER enfant : `
        + `${appele} n'a pas reçu la requête, il est injoignable`,
    };
  }
  const motifs = motifsRefus(span);
  return {
    service: span.service,
    span: resume(span),
    injoignable: false,
    raison: `le span ${span.genre} ${span.nom} de ${span.service} (${coucheDe(span)}) est le span en ERROR le plus profond${type}`
      + `${evenements}${motifs.length ? ` (motif ${motifs.join(', ')})` : ''}, sans descendant en ERROR`,
  };
}

/** Les lignes de journal qui disent un échec. */
const MESSAGES_ECHEC = ['location.echec', 'parc.mouvement_refuse'];

/** Les champs du métier d'une ligne : les seuls qu'on recopie (jamais la pile). */
const champsMetier = (ligne) => Object.fromEntries(Object.entries(ligne).filter(([k]) => /^(location|parc)\./.test(k)));

/**
 * Les preuves d'un échec : les lignes location.echec et parc.mouvement_refuse de cette
 * trace, chacune appariée au span de même TraceId et de même SpanId ; ce que le journal
 * déclare (étape, motif, service en cause) ; l'origine calculée dans la trace ; leur
 * accord ; et les enfants du span de l'opération, dans l'ordre, avec leur statut.
 *
 * @param lignes { locations: [..], parc: [..] }, lignes déjà lues en JSON
 * @return { traceId, etape, motif, serviceDeclare, origine, accord, lignes, operation, enfants }
 */
export function preuvesEchec(lot, lignes) {
  const traceId = lot[0]?.traceId ?? null;
  const brutes = Object.entries(lignes).flatMap(([service, liste]) => liste
    .filter((l) => traceId && l.trace_id === traceId && MESSAGES_ECHEC.includes(l.message))
    .map((l) => ({ ...l, service })));
  const paires = apparier(brutes, lot);
  const echec = brutes.find((l) => l.message === 'location.echec');
  const operation = (echec && lot.find((s) => s.spanId === echec.span_id && /^location\./.test(s.nom)))
    ?? lot.find((s) => s.nom === 'location.ouverture' || s.nom === 'location.restitution') ?? null;
  const origine = origineEchec(lot);
  const serviceDeclare = echec?.['location.service_en_cause'] ?? operation?.attributs['location.service_en_cause'] ?? null;
  return {
    traceId,
    etape: echec?.['location.etape'] ?? operation?.attributs['location.etape'] ?? null,
    motif: echec?.['location.motif'] ?? operation?.attributs['location.motif'] ?? null,
    serviceDeclare,
    origine,
    accord: Boolean(serviceDeclare) && origine?.service === serviceDeclare,
    lignes: paires.map(({ ligne, span }) => ({
      service: ligne.service,
      message: ligne.message,
      niveau: ligne.level,
      spanId: ligne.span_id ?? null,
      identifiee: identifiee(ligne),
      champs: champsMetier(ligne),
      span: span ? resume(span) : null,
    })),
    operation: operation ? { ...resume(operation), message: operation.message } : null,
    enfants: operation ? enfantsDe(lot, operation).sort((a, b) => a.debut - b.debut)
      .map((e) => ({ ...resume(e), couche: coucheDe(e) })) : [],
  };
}

/** Un nombre à la française : une décimale, une virgule. */
export const fr = (x, decimales = 1) => Number(x).toFixed(decimales).replace('.', ',');

/** Une part en pour cent, à une décimale. */
const pct = (part) => `${fr(part * 100)} %`;

/** Les attributs du métier d'un événement, en clair. */
const attributsEnClair = (attributs) => Object.entries(attributs ?? {})
  .filter(([k]) => /^(location|parc)\./.test(k))
  .map(([k, v]) => `${k.replace(/^(location|parc)\./, '')}=${v}`).join(' ');

/**
 * La trace en arbre, une ligne par span : indentation, durée, part de la racine, temps
 * propre, couche, service, ERREUR ; sous chaque span, ses événements avec leur décalage
 * depuis le début du span (« @ +8,3 ms parc.velos_lus »). On n'imprime d'un événement
 * que son nom et ses attributs du métier : jamais le message ni la pile d'une exception.
 */
export function arbre(lot, propres = tempsPropre(lot)) {
  if (lot.length === 0) return [];
  const racine = racineDe(lot);
  const total = racine ? duree(racine) : Math.max(...lot.map(duree));
  const ids = new Set(lot.map((s) => s.spanId));
  const sortie = [`${'span'.padEnd(64)} ${'durée'.padStart(10)}  ${'part'.padStart(7)}  ${'propre'.padStart(10)}  couche, service`];
  const descendre = (s, profondeur) => {
    const retrait = '  '.repeat(profondeur);
    const part = total > 0 ? duree(s) / total : 0;
    sortie.push(`${`${retrait}${raccourcir(s.nom)}`.padEnd(64)} ${`${fr(duree(s))} ms`.padStart(10)}  ${pct(part).padStart(7)}  `
      + `${`${fr(propres.get(s.spanId) ?? 0)} ms`.padStart(10)}  ${coucheDe(s)}, ${s.service}${s.statut === 'ERROR' ? '  ERREUR' : ''}`);
    for (const e of [...s.evenements].sort((a, b) => (a.instant ?? 0) - (b.instant ?? 0))) {
      const decalage = e.instant === undefined ? '' : `+${fr(e.instant - s.debut)} ms `;
      const attributs = attributsEnClair(e.attributs);
      sortie.push(`${retrait}  @ ${decalage}${e.nom}${attributs ? `  ${attributs}` : ''}`);
    }
    enfantsDe(lot, s).sort((a, b) => a.debut - b.debut).forEach((e) => descendre(e, profondeur + 1));
  };
  lot.filter((s) => !s.parentSpanId || !ids.has(s.parentSpanId)).sort((a, b) => a.debut - b.debut)
    .forEach((s) => descendre(s, 0));
  return sortie;
}

/**
 * L'analyse de la lenteur d'une trace de rapport : tout ce que conclureLenteur lit.
 *
 * @return { traceId, total, repartition, dominantes, consolidation, partBase, agentSeul }
 */
export function analyserLenteur(lot) {
  const rep = repartition(lot);
  return {
    traceId: lot[0]?.traceId ?? null,
    total: rep?.total ?? 0,
    repartition: rep,
    dominantes: operationsDominantes(lot),
    consolidation: decomposerConsolidation(lot),
    partBase: partBase(rep),
    agentSeul: vueAgentSeul(lot),
  };
}

/**
 * La conclusion sur la lenteur, construite à partir des nombres de chaque rapport.
 *
 * <p>Elle est établie si, pour chaque rapport, la seule opération dominante (80 %) est
 * parc.consolidation_indice, les lectures en base font moins de 5 % du rapport, aucun
 * enfant de la consolidation ne se termine après parc.velos_lus, et la somme des temps
 * propres retombe sur la durée de la racine à 1 ms près ; et si deux rapports au moins,
 * sur deux nombres de vélos différents, ont la même consolidation après lecture à 10 %
 * près.</p>
 *
 * @param rapports les analyses rendues par analyserLenteur, chacune avec sa station
 * @return { ok, phrases }
 */
export function conclureLenteur(rapports) {
  const phrases = [];
  let ok = rapports.length >= 2;
  if (!ok) phrases.push(`Non établi : ${rapports.length} rapport(s) analysé(s), il en faut deux.`);
  for (const r of rapports) {
    const [premiere] = r.dominantes;
    const c = r.consolidation;
    const unique = r.dominantes.length === 1 && premiere?.nom === CONSOLIDATION && premiere.part >= PART_MINIMUM;
    const base = r.partBase < PART_BASE_MAXIMUM;
    const rien = c !== null && c.enfantsApres === 0;
    const somme = r.repartition !== null && Math.abs(r.repartition.ecart) <= ECART_SOMME_MAXIMUM;
    ok = ok && unique && base && rien && somme;
    phrases.push(`Rapport ${r.station ?? c?.station ?? '?'} (${r.traceId}) : ${fr(r.total)} ms à la racine. `
      + (premiere ? `Le plus gros temps propre est celui de ${premiere.nom} (${premiere.service}), ${fr(premiere.propre)} ms, `
        + `soit ${pct(premiere.part)} ; ${r.dominantes.length} opération(s) suffisent à cumuler ${pct(PART_MINIMUM)}.` : 'Aucune opération.'));
    phrases.push(`  Les lectures en base (dépôt, ORM et SQL, dans les deux services) font ${pct(r.partBase)} du rapport.`);
    if (c) {
      phrases.push(`  Dans la consolidation (${fr(c.total)} ms), la lecture de ${c.velosConsolides} vélo(s) se termine à `
        + `+${fr(c.lecture)} ms (${VELOS_LUS}) ; ses ${c.enfants} lecture(s) en base font ${fr(c.sql)} ms ; `
        + `les ${fr(c.apres)} ms qui suivent n'ont ${c.enfantsApres === 0 ? 'aucun span enfant' : 'pas que de la consolidation'} `
        + `(${c.enfantsApres} enfant(s) se termine(nt) après l'événement).`);
    }
    const a = r.agentSeul?.dominantes?.[0];
    if (a) {
      phrases.push(`  L'agent seul (${r.agentSeul.retires} span(s) manuel(s) retiré(s)) aurait désigné le ${a.genre} ${a.nom} `
        + `de ${a.service}, ${pct(a.part)} de temps propre, sans dire ce qu'y fait le code.`);
    }
    if (!unique) phrases.push(`  Non établi : la seule opération dominante n'est pas ${CONSOLIDATION}, ou elle fait moins de ${pct(PART_MINIMUM)}.`);
    if (!base) phrases.push(`  Non établi : les lectures en base font au moins ${pct(PART_BASE_MAXIMUM)} du rapport.`);
    if (!rien) phrases.push(`  Non établi : pas de décomposition de ${CONSOLIDATION}, ou un enfant se termine après ${VELOS_LUS}.`);
    if (!somme) phrases.push(`  Non établi : la somme des temps propres s'écarte de la racine de plus de ${ECART_SOMME_MAXIMUM} ms.`);
  }
  const avecConsolidation = rapports.filter((r) => r.consolidation);
  const volumes = [...new Set(avecConsolidation.map((r) => r.consolidation.velosConsolides))];
  const apres = avecConsolidation.map((r) => r.consolidation.apres);
  const ecart = apres.length ? (Math.max(...apres) - Math.min(...apres)) / Math.max(...apres) : 1;
  const independant = volumes.length >= 2 && ecart <= ECART_APRES_MAXIMUM;
  if (avecConsolidation.length >= 2) {
    phrases.push(`Avec ${avecConsolidation.map((r) => `${r.consolidation.velosConsolides} vélo(s)`).join(' comme avec ')}, `
      + `la consolidation après lecture dure ${apres.map((x) => `${fr(x)} ms`).join(' et ')} `
      + `(écart ${pct(ecart)}) : ${independant ? 'ce temps ne dépend pas du nombre de vélos lus.' : 'on ne peut pas conclure sur le volume lu.'}`);
  }
  ok = ok && independant;
  phrases.push(ok
    ? `Conclusion établie : le temps du rapport est dans ${CONSOLIDATION}, dans le service du parc, après la lecture en base, `
      + 'et ni les lectures en base ni le volume lu ne l\'expliquent.'
    : 'Conclusion non établie : voir les lignes « Non établi » ci-dessus.');
  return { ok, phrases };
}

/**
 * La conclusion sur les échecs, cas par cas.
 *
 * <p>Un cas est établi si son statut est l'attendu, s'il a sa ligne location.echec, si
 * chacune de ses lignes retrouve son span (même TraceId et même SpanId), si l'origine
 * calculée dans la trace est le service attendu, et si elle est d'accord avec le
 * service en cause déclaré dans le journal.</p>
 *
 * @param cas [{ libelle, attendu, statut, serviceAttendu, preuves }], preuves rendues par preuvesEchec (ou null)
 * @return { ok, phrases }
 */
export function conclureEchec(cas) {
  const phrases = [];
  let ok = cas.length > 0;
  for (const c of cas) {
    const p = c.preuves;
    const statut = c.statut === c.attendu;
    const ligne = Boolean(p?.lignes.some((l) => l.message === 'location.echec'));
    const appariees = Boolean(p) && p.lignes.every((l) => l.span !== null);
    const origine = p?.origine?.service === c.serviceAttendu;
    const accord = Boolean(p?.accord);
    const etabli = statut && ligne && appariees && origine && accord;
    ok = ok && etabli;
    phrases.push(`${c.libelle} : statut ${c.statut} (attendu ${c.attendu})${p ? `, TraceId ${p.traceId}` : ', trace introuvable'}.`);
    if (!p) continue;
    phrases.push(`  Le journal déclare service_en_cause=${p.serviceDeclare ?? 'absent'}, étape ${p.etape ?? '?'}, motif ${p.motif ?? '?'}.`);
    phrases.push(`  La trace désigne ${p.origine?.service ?? 'aucun service'}${p.origine ? ` : ${p.origine.raison}` : ''}.`);
    for (const l of p.lignes) {
      phrases.push(`  Ligne ${l.service} ${l.niveau} ${l.message} span_id=${l.spanId ?? 'absent'} : `
        + (l.span ? `appariée au span ${l.span.genre} ${l.span.nom} de ${l.span.service}.` : 'aucun span de même TraceId et SpanId.'));
    }
    if (!statut) phrases.push(`  Non établi : statut ${c.statut} au lieu de ${c.attendu}.`);
    if (!ligne) phrases.push('  Non établi : aucune ligne location.echec dans cette trace.');
    if (!appariees) phrases.push('  Non établi : une ligne ne retrouve pas son span.');
    if (!origine) phrases.push(`  Non établi : l'origine calculée n'est pas ${c.serviceAttendu}.`);
    if (!accord) phrases.push('  Non établi : le journal et la trace ne désignent pas le même service.');
    if (etabli) phrases.push(`  Établi : journal et trace désignent tous deux ${p.origine.service}.`);
  }
  phrases.push(ok ? 'Conclusion établie : pour chaque échec, la trace et le journal désignent le même service, celui attendu.'
    : 'Conclusion non établie : voir les lignes « Non établi » ci-dessus.');
  return { ok, phrases };
}

/** Les attributs d'une réponse de Jaeger qu'on ne conserve jamais : ils recopient le texte d'une exception. */
export const ATTRIBUTS_RETIRES = ['exception.message', 'exception.stacktrace'];

/**
 * Une copie de la réponse de Jaeger sans les attributs ATTRIBUTS_RETIRES, ni sur les
 * spans ni sur leurs événements. Le reste est gardé tel quel : aplatir() la relit.
 */
export function expurger(reponse) {
  const copie = structuredClone(reponse);
  const filtrer = (liste) => (liste ?? []).filter((a) => !ATTRIBUTS_RETIRES.includes(a.key));
  for (const lot of Array.isArray(copie) ? copie : [copie]) {
    for (const rs of lot?.result?.resourceSpans ?? []) {
      for (const ss of rs.scopeSpans ?? []) {
        for (const s of ss.spans ?? []) {
          if (s.attributes) s.attributes = filtrer(s.attributes);
          for (const e of s.events ?? []) if (e.attributes) e.attributes = filtrer(e.attributes);
        }
      }
    }
  }
  return copie;
}

/** Une ouverture avec un mauvais mot de passe : 401, refus du seul service des locations. */
const ouvrirMauvaisMotDePasse = (codeStation) => ({
  methode: 'POST', chemin: '/locations', corps: { codeStation, courriel: ADRESSE, motDePasse: 'faux' },
});

/**
 * Les deux stations des rapports, qui n'ont pas le même nombre de vélos : deux à ST-MOSSON,
 * et à ST-COMEDIE cinq après les sept scénarios fournis, six sur des services neufs.
 */
export const STATIONS_LENTEUR = ['ST-COMEDIE', 'ST-MOSSON'];

/**
 * Les pas à jouer. Pour la lenteur : ouvrir à chaque station, le rapport de chacune,
 * puis rendre chaque vélo à sa station de départ. Pour l'échec : chaque pas porte le
 * service qu'on attend comme origine.
 *
 * @return { lenteur: [..], echec: [..] }, chaque pas { libelle, route, attendu, requete, apres?, station?, serviceAttendu? }
 */
export function planDesPas(avec409 = false) {
  const ref = (ctx, st) => ctx[st] ?? 'absente';
  const lenteur = [
    ...STATIONS_LENTEUR.map((st) => ({
      libelle: () => `ouvrir à ${st}`, route: ROUTES.ouvrir, attendu: 201, requete: () => REQUETES.ouvrir(st),
      apres: (ctx, reponse) => { ctx[st] = reponse.corps?.reference; },
    })),
    ...STATIONS_LENTEUR.map((st) => ({
      libelle: (ctx) => `rapport ${ref(ctx, st)} (${st})`, route: ROUTES.rapport, attendu: 200, station: st,
      requete: (ctx) => REQUETES.rapport(ref(ctx, st)),
    })),
    ...STATIONS_LENTEUR.map((st) => ({
      libelle: (ctx) => `rendre ${ref(ctx, st)} à ${st}`, route: ROUTES.rendre, attendu: 200,
      requete: (ctx) => REQUETES.rendre(ref(ctx, st), st),
    })),
  ];
  const echec = [
    { libelle: () => 'ouvrir à ST-PEYROU (hors service)', route: ROUTES.ouvrir, attendu: 503, serviceAttendu: 'parc',
      requete: () => REQUETES.ouvrir('ST-PEYROU') },
    { libelle: () => 'ouvrir avec un mauvais mot de passe', route: ROUTES.ouvrir, attendu: 401, serviceAttendu: 'locations',
      requete: () => ouvrirMauvaisMotDePasse('ST-COMEDIE') },
    ...(avec409 ? [{ libelle: () => 'ouvrir à ST-GARE (sans vélo)', route: ROUTES.ouvrir, attendu: 409, serviceAttendu: 'parc',
      requete: () => REQUETES.ouvrir('ST-GARE') }] : []),
  ];
  return { lenteur, echec };
}

/** Les lignes d'une répartition, d'opérations dominantes et de la vue de l'agent seul. */
function lignesAnalyse(a) {
  const sortie = [];
  if (a.repartition) {
    sortie.push('', `Répartition des temps propres (somme ${fr(a.repartition.somme)} ms pour une racine de ${fr(a.repartition.total)} ms) :`);
    for (const l of a.repartition.lignes) {
      sortie.push(`  ${l.service.padEnd(10)} ${l.couche.padEnd(34)} ${`${fr(l.ms)} ms`.padStart(10)}  ${pct(l.part).padStart(7)}  (${l.spans} span(s))`);
    }
    sortie.push(`  lectures en base (dépôt, ORM et SQL) : ${pct(a.partBase)}`);
  }
  sortie.push('', `Opérations dominantes (cumul jusqu'à ${pct(PART_MINIMUM)}) :`);
  for (const d of a.dominantes) {
    sortie.push(`  ${d.nom}  (${d.service}, ${d.genre}, ${d.couche})  propre ${fr(d.propre)} ms  ${pct(d.part)}  cumul ${pct(d.cumul)}`);
  }
  if (a.consolidation) {
    const c = a.consolidation;
    sortie.push('', `Décomposition de ${CONSOLIDATION} (station ${c.station}, ${c.velosConsolides} vélo(s)) :`,
      `  total ${fr(c.total)} ms ; lecture jusqu'à ${VELOS_LUS} ${fr(c.lecture)} ms ; après l'événement ${fr(c.apres)} ms`,
      `  ${c.enfants} enfant(s), ${fr(c.sql)} ms au total ; ${c.enfantsApres} enfant(s) se termine(nt) après l'événement`);
  }
  const v = a.agentSeul;
  if (v?.repartition) {
    sortie.push('', `Vue de l'agent seul (${v.retires} span(s) manuel(s) retiré(s), enfants rattachés au grand-parent) :`);
    for (const l of v.repartition.lignes) sortie.push(`  ${l.service.padEnd(10)} ${l.couche.padEnd(34)} ${`${fr(l.ms)} ms`.padStart(10)}  ${pct(l.part).padStart(7)}`);
    for (const d of v.dominantes) sortie.push(`  dominante : ${d.genre} ${d.nom} (${d.service})  propre ${fr(d.propre)} ms  ${pct(d.part)}`);
  }
  return sortie;
}

/** Les lignes des preuves d'un échec. */
function lignesPreuves(p) {
  const sortie = ['', `Origine calculée dans la trace : ${p.origine?.service ?? 'aucune'}`
    + `${p.origine ? ` (span ${p.origine.span.genre} ${p.origine.span.nom}, ${p.origine.span.spanId})` : ''}`];
  if (p.origine) sortie.push(`  ${p.origine.raison}`);
  sortie.push(`Déclaré dans le journal : service_en_cause=${p.serviceDeclare ?? 'absent'}, étape ${p.etape ?? '?'}, motif ${p.motif ?? '?'}`,
    `Accord journal et trace : ${p.accord ? 'oui' : 'NON'}`, '', 'Lignes de journal de cette trace :');
  if (p.lignes.length === 0) sortie.push('  aucune');
  for (const l of p.lignes) {
    sortie.push(`  ${l.service.padEnd(9)} ${String(l.niveau).padEnd(5)} ${l.message}  span_id=${l.spanId ?? 'absent'}  `
      + `${attributsEnClair(l.champs)}  ->  ${l.span ? `${l.span.genre} ${l.span.nom} (${l.span.service})` : 'aucun span apparié'}`);
  }
  if (p.operation) {
    sortie.push('', `Enfants de ${p.operation.nom} (${p.operation.statut}${p.operation.message ? ` « ${p.operation.message} »` : ''}), dans l'ordre :`);
    for (const e of p.enfants) sortie.push(`  ${e.genre.padEnd(8)} ${e.nom.padEnd(40)} ${e.statut.padEnd(5)}  ${e.couche}, ${e.service}`);
  }
  return sortie;
}

/** Lit les deux journaux, s'ils existent. */
function lireJournaux() {
  const lire = (nom) => (fs.existsSync(fichierJournal(nom))
    ? lireLignes(fs.readFileSync(fichierJournal(nom), 'utf8')).lignes : []);
  return { locations: lire('locations'), parc: lire('parc') };
}

/** Le diagnostic d'une seule trace, pour --trace et --fichier : lenteur, et origine si un span est en ERROR. */
function diagnosticUnique(lot, lignes) {
  const sortie = [`Trace ${lot[0].traceId}, ${lot.length} spans`, '', ...arbre(lot)];
  if (racineDe(lot)) sortie.push(...lignesAnalyse(analyserLenteur(lot)));
  if (lot.some((s) => s.statut === 'ERROR')) sortie.push(...lignesPreuves(preuvesEchec(lot, lignes)));
  return sortie;
}

async function lireJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Jaeger a répondu ${r.status}`);
  return r.json();
}

async function principal() {
  const args = process.argv.slice(2);
  const option = (nom) => {
    const i = args.indexOf(nom);
    return i !== -1 && args[i + 1] ? args[i + 1] : null;
  };
  const jaeger = option('--jaeger') ?? 'http://localhost:16686';
  const traceDemandee = option('--trace');
  const fichierDemande = option('--fichier');

  //  Une trace déjà enregistrée : on l'analyse, sans rien jouer ni rien écrire.
  if (traceDemandee || fichierDemande) {
    let reponse;
    try {
      reponse = fichierDemande ? JSON.parse(fs.readFileSync(fichierDemande, 'utf8'))
        : await lireJson(`${jaeger}/api/v3/traces/${encodeURIComponent(traceDemandee)}`);
    } catch (e) {
      console.error(`${fichierDemande ? `fichier illisible : ${fichierDemande}` : `Jaeger injoignable sur ${jaeger}`} (${e.message})`);
      process.exitCode = 2;
      return;
    }
    const traces = [...parTrace(dedoublonner(aplatir(reponse ?? {}))).values()];
    if (traces.length === 0) {
      console.error(`aucun span dans ${fichierDemande ?? `la trace ${traceDemandee} (inconnue de Jaeger, ou effacée par un redémarrage)`}`);
      process.exitCode = 2;
      return;
    }
    const lignes = lireJournaux();
    console.log(traces.flatMap((lot) => [...diagnosticUnique(lot, lignes), '']).join('\n'));
    return;
  }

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
    const r = await fetch(`${jaeger}/api/v3/services`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`statut ${r.status}`);
  } catch (e) {
    console.error(`Jaeger injoignable sur ${jaeger} (${e.message}) : docker compose -f observabilite/docker-compose.yml up -d`);
    process.exitCode = 2;
    return;
  }

  const plan = planDesPas(args.includes('--avec-409'));
  const maintenant = () => performance.timeOrigin + performance.now();
  const ctx = {};
  const jouer = async (liste) => {
    const joues = [];
    for (const p of liste) {
      const debut = maintenant();
      let reponse = { statut: 0, corps: null };
      try {
        const { methode, chemin, corps } = p.requete(ctx);
        reponse = await appeler(`${URL_LOCATIONS}${chemin}`, { methode, corps });
      } catch (e) {
        console.error(`  requête impossible (${e.message})`);
      }
      const fin = maintenant();
      p.apres?.(ctx, reponse);
      joues.push({ ...p, libelle: p.libelle(ctx), statut: reponse.statut, debut, fin });
    }
    return joues;
  };
  const lenteur = await jouer(plan.lenteur);
  const echec = await jouer(plan.echec);
  const tous = [...lenteur, ...echec];

  //  On retrouve chaque trace par la route et la fenêtre de sa requête, puis on relit
  //  la trace entière par son TraceId : c'est cette réponse qu'on analyse et qu'on conserve.
  const spans = await chercherTraces(jaeger, tous);
  for (const p of tous) {
    const lot = traceDuPas(spans, p);
    p.traceId = lot?.[0]?.traceId ?? null;
    p.lot = lot;
    p.brute = null;
    if (!p.traceId || !(p.route === ROUTES.rapport || p.serviceAttendu)) continue;
    try {
      const reponse = await lireJson(`${jaeger}/api/v3/traces/${p.traceId}`);
      if (reponse) {
        p.brute = expurger(reponse);
        p.lot = dedoublonner(aplatir(p.brute));
      }
    } catch {
      //  On garde les spans de la recherche : la trace y est déjà entière.
    }
  }
  const obs = tous.map((p) => ({ trace: p.lot }));
  const lignes = lireJournaux();

  const enTete = (titre, pas) => [titre, `exécution du ${new Date().toISOString()}`, '', 'Requêtes jouées :',
    ...pas.map((p) => `  ${p.libelle.padEnd(40)} ${`${p.statut} (${p.attendu})`.padEnd(10)} ${p.traceId ?? 'trace introuvable'}`)];
  const statutsOk = (pas) => pas.every((p) => p.statut === p.attendu);

  const rapports = lenteur.filter((p) => p.route === ROUTES.rapport && p.lot)
    .map((p) => ({ ...analyserLenteur(p.lot), station: p.station, lot: p.lot }));
  const conclusionLenteur = conclureLenteur(rapports);
  const lenteurOk = statutsOk(lenteur) && conclusionLenteur.ok;
  const texteLenteur = [...enTete('Diagnostic de la lenteur du rapport (étape C2, Q1)', lenteur),
    `  statuts attendus : ${statutsOk(lenteur) ? 'OK' : 'ECHEC'}`];
  for (const r of rapports) {
    texteLenteur.push('', `=== Rapport ${r.station}, trace ${r.traceId} ===`, '', ...arbre(r.lot), ...lignesAnalyse(r));
  }
  texteLenteur.push('', '=== Conclusion ===', ...conclusionLenteur.phrases);

  const cas = echec.map((p) => ({ ...p, preuves: p.lot ? preuvesEchec(p.lot, lignes) : null }));
  const conclusionEchec = conclureEchec(cas);
  const texteEchec = [...enTete('Diagnostic des échecs (étape C2, Q2)', echec)];
  for (const c of cas.filter((x) => x.lot)) {
    texteEchec.push('', `=== ${c.libelle}, trace ${c.traceId} ===`, '', ...arbre(c.lot), ...lignesPreuves(c.preuves));
  }
  texteEchec.push('', '=== Conclusion ===', ...conclusionEchec.phrases);

  const resume = ['Diagnostic (étape C2)', '', 'Lenteur du rapport :'];
  for (const r of rapports) {
    const d = r.dominantes[0];
    resume.push(`  ${r.station.padEnd(11)} ${r.traceId}  racine ${fr(r.total)} ms  `
      + `${d ? `dominante ${d.nom} ${pct(d.part)}` : 'aucune dominante'}  base ${pct(r.partBase)}  `
      + `${r.consolidation ? `vélos ${r.consolidation.velosConsolides}, après lecture ${fr(r.consolidation.apres)} ms` : ''}`);
  }
  resume.push(`  ${lenteurOk ? 'établie' : 'NON ÉTABLIE'}`, '', 'Échecs :');
  for (const c of cas) {
    resume.push(`  ${c.libelle.padEnd(36)} ${String(c.statut).padEnd(4)} ${c.traceId ?? 'trace introuvable'}  `
      + `origine ${c.preuves?.origine?.service ?? '?'}, journal ${c.preuves?.serviceDeclare ?? '?'}, `
      + `${c.preuves?.lignes.filter((l) => l.span).length ?? 0}/${c.preuves?.lignes.length ?? 0} ligne(s) appariée(s)`);
  }
  resume.push(`  ${conclusionEchec.ok ? 'établie' : 'NON ÉTABLIE'}`);

  const code = codeDeSortie(obs, (lenteurOk ? 0 : 1) + (conclusionEchec.ok ? 0 : 1));
  if (code === 2) {
    //  On n'écrase pas les preuves d'une exécution précédente par une exécution sans traces.
    console.log(resume.join('\n'));
    console.error(`Jaeger n'a pas reçu les spans (aucune des ${tous.length} requêtes n'a sa trace), relancer plus tard. `
      + 'Le Collector tourne-t-il ? Les services ont-ils été démarrés avec --agent ?');
    process.exitCode = 2;
    return;
  }

  const fichiers = new Map([
    [path.join(DOSSIER_DIAGNOSTICS, 'lenteur.txt'), `${texteLenteur.join('\n')}\n`],
    [path.join(DOSSIER_DIAGNOSTICS, 'echec.txt'), `${texteEchec.join('\n')}\n`],
    ...tous.filter((p) => p.brute).map((p) => [path.join(DOSSIER_DIAGNOSTICS, 'traces', `${p.traceId}.json`),
      `${JSON.stringify(p.brute, null, 2)}\n`]),
  ]);
  //  Dernier garde-fou : rien de ce qu'on écrit ne doit contenir le mot de passe ou l'adresse.
  const sorties = [...fichiers.values(), resume.join('\n')].flatMap((texte) => fuites(texte));
  if (sorties.length > 0) {
    console.error(`ECHEC : la sortie contiendrait une donnée saisie (${[...new Set(sorties)].length} motif(s)) ; rien n'est écrit.`);
    process.exitCode = 1;
    return;
  }
  fs.rmSync(path.join(DOSSIER_DIAGNOSTICS, 'traces'), { recursive: true, force: true });
  fs.mkdirSync(path.join(DOSSIER_DIAGNOSTICS, 'traces'), { recursive: true });
  for (const [chemin, texte] of fichiers) fs.writeFileSync(chemin, texte, 'utf8');

  const relatif = (p) => path.relative(RACINE, p).split(path.sep).join('/');
  resume.push('', code === 0 ? 'OK : les deux conclusions sont établies.' : 'ECHEC : une conclusion au moins n\'est pas établie.',
    `Sorties conservées dans ${relatif(DOSSIER_DIAGNOSTICS)}/ : lenteur.txt, echec.txt, traces/ (${fichiers.size - 2} trace(s)).`);
  console.log(resume.join('\n'));
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
