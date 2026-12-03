/**
 * Les scénarios ajoutés à l'étape C1 : 8, 9 et 10, à la suite des sept fournis.
 *
 * <p>Chacun a un but d'observation écrit : ce qu'il doit faire apparaître, et dans
 * quel signal. Le script joue les requêtes, retrouve dans Jaeger la trace de chacune
 * et dans les deux journaux les lignes de même TraceId, imprime ce qu'on y voit, et
 * vérifie que le but est visible.</p>
 *
 * <p>Procédure : README, § 7, « Les scénarios avec la chaîne, et les scénarios
 * ajoutés ». Sans option, il joue les scénarios 8 et 9 (les deux services démarrés
 * avec --agent) ; avec --parc-arrete, le scénario 10 (le parc arrêté, les locations
 * démarrées). L'option --jaeger donne une autre adresse de Jaeger.</p>
 *
 * <p>La sortie est aussi écrite dans preuves/scenarios/scenarios-ajoutes.txt (ou
 * scenario-parc-arrete.txt), remplacée à chaque exécution.</p>
 *
 * <p>Code de sortie : 0 si chaque statut est celui attendu et chaque but visible,
 * 1 sinon, 2 si les services ne sont pas dans l'état demandé, si Jaeger ne
 * répond pas, ou s'il n'a la trace d'aucune requête (spans pas encore reçus).</p>
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RACINE, SERVICES, URL_LOCATIONS, appeler, attendreStabilite, fichierJournal, portOccupe } from './lib.mjs';
import { aplatir, dedoublonner, parTrace } from './controler-traces.mjs';
import { lireLignes } from './controler-journaux.mjs';
import { ADRESSE, SECRET } from './requetes-hostiles.mjs';

/** Les routes du service des locations, telles que l'agent nomme leur span SERVER. */
export const ROUTES = {
  ouvrir: 'POST /locations',
  rapport: 'GET /locations/{reference}/rapport',
  rendre: 'POST /locations/{reference}/restitution',
};

/** Le span qui porte la lenteur du rapport, côté parc (étape B2). */
export const CONSOLIDATION = 'parc.consolidation_indice';

/** Part minimale du rapport passée dans la consolidation pour que le but 8 soit visible. */
export const PART_MINIMUM = 0.8;

/** Le dossier où l'on conserve les sorties ; il n'est pas versionné. */
export const DOSSIER_PREUVES = path.join(RACINE, 'preuves', 'scenarios');

//  L'abonné de démonstration : il ne part que dans le corps d'une ouverture, jamais dans une URL,
//  et n'est jamais imprimé.
const ouvrir = (codeStation) => ({
  methode: 'POST', chemin: '/locations', corps: { codeStation, courriel: ADRESSE, motDePasse: SECRET },
});
const rapport = (reference) => ({ methode: 'GET', chemin: `/locations/${encodeURIComponent(reference)}/rapport` });
const rendre = (reference, codeStation) => ({
  methode: 'POST', chemin: `/locations/${encodeURIComponent(reference)}/restitution`, corps: { codeStation },
});

/** Les trois requêtes, fonctions pures de leurs paramètres ; diagnostiquer.mjs les joue aussi. */
export const REQUETES = { ouvrir, rapport, rendre };

/** La référence lue dans une réponse ; « absente » si l'ouverture a échoué, et la suite le montrera. */
const ref = (ctx, cle) => ctx[cle] ?? 'absente';

/** Les trois stations du scénario 8 : deux de cinq vélos, une de deux. */
const STATIONS_8 = ['ST-COMEDIE', 'ST-ARCEAUX', 'ST-MOSSON'];

/**
 * Les trois scénarios. Chaque pas décrit sa requête par une fonction pure du contexte
 * (les références lues dans les réponses précédentes), la route attendue de son span
 * SERVER et son statut attendu. `apres` note dans le contexte ce que la réponse apprend.
 */
export const SCENARIOS = [
  {
    numero: 8,
    nom: 'rapport à chaud, sur trois stations',
    but: 'la lenteur du rapport est la même à chaque station, et presque tout son temps '
      + `est dans ${CONSOLIDATION}, dans le service du parc, et non dans les lectures en base`,
    signaux: ['trace'],
    mode: 'normal',
    pas: [
      ...STATIONS_8.map((st) => ({
        libelle: () => `ouvrir à ${st}`,
        route: ROUTES.ouvrir,
        attendu: 201,
        requete: () => ouvrir(st),
        apres: (ctx, reponse) => { ctx[st] = reponse.corps?.reference; },
      })),
      ...STATIONS_8.map((st) => ({
        libelle: (ctx) => `rapport ${ref(ctx, st)} (${st})`,
        route: ROUTES.rapport,
        attendu: 200,
        requete: (ctx) => rapport(ref(ctx, st)),
      })),
      //  On rend chaque vélo à sa station de départ : le parc reste comme on l'a trouvé.
      ...STATIONS_8.map((st) => ({
        libelle: (ctx) => `rendre ${ref(ctx, st)} à ${st}`,
        route: ROUTES.rendre,
        attendu: 200,
        requete: (ctx) => rendre(ref(ctx, st), st),
      })),
    ],
    butVisible: (obs) => {
      const rapports = obs.filter((o) => o.route === ROUTES.rapport);
      return rapports.length === STATIONS_8.length
        && rapports.every((o) => (o.trace?.consolidation?.part ?? 0) >= PART_MINIMUM);
    },
  },
  {
    numero: 9,
    nom: 'restitution refusée par le parc, rattrapée, puis refusée par les locations',
    but: 'un échec à une autre étape que le retrait (depot_parc), causé par le parc, après lequel '
      + 'la location reste en cours et se rend à sa station de départ ; puis un refus causé par le seul '
      + 'service des locations, sans span du parc. Le service en cause se lit dans les mêmes champs, '
      + 'dans les deux signaux',
    signaux: ['journal', 'trace'],
    mode: 'normal',
    pas: [
      {
        libelle: () => 'ouvrir à ST-TRIOLET',
        route: ROUTES.ouvrir,
        attendu: 201,
        requete: () => ouvrir('ST-TRIOLET'),
        apres: (ctx, reponse) => { ctx.reference = reponse.corps?.reference; },
      },
      {
        libelle: (ctx) => `rendre ${ref(ctx, 'reference')} à ST-PEYROU`,
        route: ROUTES.rendre,
        attendu: 503,
        requete: (ctx) => rendre(ref(ctx, 'reference'), 'ST-PEYROU'),
      },
      //  Rendu à sa station de départ : le parc reste comme on l'a trouvé, le scénario se rejoue.
      {
        libelle: (ctx) => `rendre ${ref(ctx, 'reference')} à ST-TRIOLET`,
        route: ROUTES.rendre,
        attendu: 200,
        requete: (ctx) => rendre(ref(ctx, 'reference'), 'ST-TRIOLET'),
      },
      {
        libelle: (ctx) => `rendre encore ${ref(ctx, 'reference')}`,
        route: ROUTES.rendre,
        attendu: 409,
        requete: (ctx) => rendre(ref(ctx, 'reference'), 'ST-TRIOLET'),
      },
    ],
    butVisible: (obs) => {
      const [, refusParc, , refusLocations] = obs;
      const echec = (o, motif) => (o?.lignes ?? []).some((l) => l.message === 'location.echec' && l.niveau === 'WARN'
        && l.champs['location.motif'] === motif);
      const restitution = (o) => o?.trace?.notables.find((s) => s.nom === 'location.restitution');
      const r1 = restitution(refusParc);
      const r2 = restitution(refusLocations);
      return Boolean(refusParc?.trace && refusLocations?.trace)
        && r1?.statut === 'ERROR' && r1.attributs['location.etape'] === 'depot_parc'
        && r1.attributs['location.service_en_cause'] === 'parc'
        && refusParc.trace.notables.some((s) => s.service === 'parc' && s.evenements.includes('parc.mouvement_refuse'))
        && echec(refusParc, 'parc_indisponible')
        && refusParc.lignes.some((l) => l.service === 'parc' && l.message === 'parc.mouvement_refuse')
        && r2?.statut === 'ERROR' && r2.attributs['location.service_en_cause'] === 'locations'
        && !refusLocations.trace.services.includes('parc')
        && echec(refusLocations, 'deja_cloturee');
    },
  },
  {
    numero: 10,
    nom: 'le parc arrêté',
    but: 'une panne et non un refus : même code 503 qu\'au scénario 4, mais le parc n\'a pas répondu. '
      + 'Le journal le dit en ERROR avec la pile, la trace par une ConnectException sur le CLIENT et '
      + 'l\'absence de tout span du parc ; pour le rapport, seule la trace le dit',
    signaux: ['journal', 'trace'],
    mode: 'parc-arrete',
    //  Le registre des locations répond sans le parc : on y prend la dernière location.
    preparer: async (ctx, appelerRoute) => {
      const liste = await appelerRoute({ methode: 'GET', chemin: '/locations' });
      const refs = (Array.isArray(liste.corps) ? liste.corps : []).map((l) => l.reference).filter(Boolean).sort();
      ctx.reference = refs.at(-1);
    },
    pas: [
      {
        libelle: () => 'ouvrir à ST-COMEDIE',
        route: ROUTES.ouvrir,
        attendu: 503,
        requete: () => ouvrir('ST-COMEDIE'),
      },
      {
        libelle: (ctx) => `rapport ${ref(ctx, 'reference')}`,
        route: ROUTES.rapport,
        attendu: 503,
        requete: (ctx) => rapport(ref(ctx, 'reference')),
      },
    ],
    butVisible: (obs) => {
      const [ouverture, rap] = obs;
      const clientEnPanne = (o) => (o?.trace?.notables ?? []).some((s) => s.genre === 'CLIENT' && s.statut === 'ERROR'
        && String(s.attributs['error.type'] ?? '').includes('ConnectException'));
      return Boolean(ouverture?.trace && rap?.trace)
        && ouverture.lignes.some((l) => l.message === 'location.echec' && l.niveau === 'ERROR'
          && l.champs['location.motif'] === 'parc_injoignable' && l.pile > 0)
        && !ouverture.trace.services.includes('parc') && clientEnPanne(ouverture)
        && rap.lignes.length === 0
        && !rap.trace.services.includes('parc') && clientEnPanne(rap);
    },
  },
];

/**
 * La trace d'un pas : celle dont le span SERVER du service des locations porte la route
 * attendue et commence dans la fenêtre [debut, fin] de la requête (en millisecondes).
 *
 * @return les spans de cette trace, ou null s'il n'y en a aucune ou plusieurs
 */
export function traceDuPas(spans, { debut, fin, route }) {
  const entrees = spans.filter((s) => s.service === 'locations' && s.genre === 'SERVER' && s.nom === route
    && s.debut >= debut && s.debut <= fin);
  const ids = [...new Set(entrees.map((s) => s.traceId))];
  if (ids.length !== 1) return null;
  return spans.filter((s) => s.traceId === ids[0]);
}

/** Les attributs qu'on recopie d'un span : ceux du métier, et le type d'erreur. */
const attributsUtiles = (attributs) => Object.fromEntries(Object.entries(attributs ?? {})
  .filter(([k]) => /^(location|parc)\./.test(k) || k === 'error.type'));

/**
 * Résume la trace d'un pas.
 *
 * <p>La racine est le span SERVER du service des locations. Les spans « notables » sont
 * nos spans du métier (noms en location., parc., abonne.), ceux qui portent un événement
 * et ceux en ERROR. Pour un rapport, on mesure la consolidation et sa part.</p>
 *
 * @return { traceId, spans, racine, services, erreurs, notables, consolidation, countByCodeDepart }
 */
export function resumer(lot) {
  const duree = (s) => s.fin - s.debut;
  const entree = lot.filter((s) => s.service === 'locations' && s.genre === 'SERVER').sort((a, b) => a.debut - b.debut)[0];
  const racine = entree ? duree(entree) : 0;
  const consolidation = lot.find((s) => s.nom === CONSOLIDATION);
  const count = lot.find((s) => s.nom === 'LocationJpa.countByCodeDepart');
  const notables = lot
    .filter((s) => /^(location|parc|abonne)\./.test(s.nom) || s.evenements.length > 0 || s.statut === 'ERROR')
    .sort((a, b) => a.debut - b.debut)
    .map((s) => ({
      service: s.service,
      genre: s.genre,
      nom: s.nom,
      statut: s.statut,
      message: s.message,
      ms: duree(s),
      attributs: attributsUtiles(s.attributs),
      //  On garde le nom des événements, et leurs attributs du métier (pas la pile d'une exception).
      evenements: s.evenements.map((e) => e.nom),
      detailsEvenements: s.evenements.map((e) => ({ nom: e.nom, attributs: attributsUtiles(e.attributs) })),
    }));
  return {
    traceId: lot[0]?.traceId ?? null,
    spans: lot.length,
    racine,
    services: [...new Set(lot.map((s) => s.service))].sort(),
    erreurs: lot.filter((s) => s.statut === 'ERROR').map((s) => ({ service: s.service, nom: s.nom, message: s.message })),
    notables,
    consolidation: consolidation ? {
      ms: duree(consolidation),
      part: racine > 0 ? duree(consolidation) / racine : 0,
      velosConsolides: consolidation.attributs['parc.velos_consolides'],
    } : null,
    countByCodeDepart: count ? duree(count) : null,
  };
}

/** Les champs techniques d'une ligne de journal, qu'on ne recopie pas. */
const TECHNIQUES = new Set(['@timestamp', '@version', 'message', 'logger_name', 'thread_name', 'level',
  'level_value', 'trace_id', 'span_id', 'trace_flags', 'stack_trace']);

/**
 * Les lignes des deux journaux qui portent ce TraceId.
 *
 * @param lignes { locations: [..], parc: [..] }, lignes déjà lues en JSON
 * @return [{ service, message, niveau, spanId, champs, pile }], pile le nombre de lignes de la pile (0 sans)
 */
export function lignesDeTrace(lignes, traceId) {
  if (!traceId) return [];
  return Object.entries(lignes).flatMap(([service, liste]) => liste
    .filter((l) => l.trace_id === traceId)
    .map((l) => ({
      service,
      message: l.message,
      niveau: l.level,
      spanId: l.span_id,
      champs: Object.fromEntries(Object.entries(l).filter(([k]) => !TECHNIQUES.has(k))),
      pile: l.stack_trace ? l.stack_trace.split('\n').length : 0,
    })));
}

/**
 * Vérifie que les services sont dans l'état que le mode demande.
 *
 * @param mode 'normal' (scénarios 8 et 9) ou 'parc-arrete' (scénario 10)
 * @return un message qui dit quoi faire, ou null si l'état convient
 */
export function etatRequis(mode, { parc, locations }) {
  if (mode === 'parc-arrete') {
    if (parc) return 'le parc écoute encore sur le port 8081 : l\'arrêter (Ctrl-C dans son terminal), puis relancer cette commande.';
    if (!locations) return 'le service des locations n\'écoute pas sur le port 8080 : node scripts/demarrer.mjs locations --agent';
    return null;
  }
  const absents = [['parc', parc], ['locations', locations]].filter(([, ok]) => !ok).map(([nom]) => nom);
  if (absents.length) {
    return `service(s) absent(s) : ${absents.join(', ')}. Démarrer le parc puis les locations avec --agent `
      + '(node scripts/demarrer.mjs parc --agent, puis locations).';
  }
  return null;
}

/**
 * Le code de sortie, une fois les traces cherchées.
 *
 * <p>Si aucune requête n'a de trace, ce n'est pas un but manqué : Jaeger n'a pas reçu
 * les spans (Collector arrêté, export en retard). On ne conclut rien, code 2.</p>
 *
 * @param obs les observations de tous les pas, chacune avec sa trace (ou null)
 * @param echecs le nombre de scénarios sans le statut attendu ou sans leur but visible
 */
export function codeDeSortie(obs, echecs) {
  if (obs.length > 0 && obs.every((o) => !o.trace)) return 2;
  return echecs === 0 ? 0 : 1;
}

/** Une ligne d'attributs « cle=valeur », sans le préfixe location. ou parc. */
const enClair = (attributs) => Object.entries(attributs)
  .map(([k, v]) => `${k.replace(/^(location|parc)\./, '')}=${v}`).join('  ');

/** Les lignes imprimées pour un pas : le pas, ses spans notables, ses lignes de journal. */
export function imprimerPas(o) {
  const t = o.trace;
  const statut = `${o.statut} (${o.attendu})`;
  const tete = `   ${o.libelle.padEnd(34)} ${statut.padEnd(10)} ${o.ms.toFixed(0).padStart(5)} ms  `
    + (t ? `${t.traceId}  ${String(t.spans).padStart(3)} spans  racine ${t.racine.toFixed(1)} ms  ${t.erreurs.length} ERROR`
      : 'trace introuvable dans Jaeger');
  const sortie = [tete];
  if (t?.consolidation) {
    sortie.push(`       ${CONSOLIDATION} ${t.consolidation.ms.toFixed(1)} ms (${Math.round(t.consolidation.part * 100)} % de la racine)`
      + `  velos_consolides=${t.consolidation.velosConsolides ?? '?'}`
      + (t.countByCodeDepart !== null ? `  LocationJpa.countByCodeDepart ${t.countByCodeDepart.toFixed(1)} ms` : ''));
  }
  for (const s of t?.notables ?? []) {
    if (s.nom === CONSOLIDATION) continue;
    const evenements = s.detailsEvenements.map((e) => `  événement ${e.nom}${Object.keys(e.attributs).length ? ` ${enClair(e.attributs)}` : ''}`).join('');
    sortie.push(`       span    ${s.service.padEnd(9)} ${s.genre.padEnd(8)} ${s.nom}  ${s.statut}${s.message ? ` « ${s.message} »` : ''}`
      + `  ${s.ms.toFixed(1)} ms${Object.keys(s.attributs).length ? `  ${enClair(s.attributs)}` : ''}${evenements}`);
  }
  for (const l of o.lignes) {
    sortie.push(`       journal ${l.service.padEnd(9)} ${String(l.niveau).padEnd(5)} ${l.message}  span_id=${l.spanId}`
      + `${Object.keys(l.champs).length ? `  ${enClair(l.champs)}` : ''}${l.pile ? `  (pile de ${l.pile} lignes)` : ''}`);
  }
  if (t && o.lignes.length === 0) sortie.push('       journal   aucune ligne de ce TraceId');
  return sortie;
}

/**
 * Les spans de la fenêtre des pas joués, lus dans Jaeger.
 *
 * <p>L'agent exporte toutes les 200 ms : on interroge Jaeger toutes les 500 ms, au plus
 * 10 s, jusqu'à ce que chaque pas ait sa trace et que le nombre de spans ne bouge plus.
 * Une erreur de lecture compte comme une fenêtre vide : c'est l'appelant qui conclut.</p>
 *
 * @param pas les pas joués, chacun { debut, fin, route }, debut et fin en millisecondes
 * @return les spans aplatis et dédoublonnés des traces du service des locations
 */
export async function chercherTraces(jaeger, pas) {
  if (pas.length === 0) return [];
  const min = new Date(pas[0].debut - 2000).toISOString();
  const lire = async () => {
    const max = new Date(Date.now() + 60_000).toISOString();
    try {
      const r = await fetch(`${jaeger}/api/v3/traces?query.service_name=locations&query.start_time_min=${min}`
        + `&query.start_time_max=${max}&query.num_traces=200`, { signal: AbortSignal.timeout(5000) });
      return r.ok ? dedoublonner(aplatir(await r.json())) : [];
    } catch {
      return [];
    }
  };
  return attendreStabilite(lire, { pret: (spans) => pas.every((p) => traceDuPas(spans, p) !== null) });
}

async function principal() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--jaeger');
  const jaeger = i !== -1 && args[i + 1] ? args[i + 1] : 'http://localhost:16686';
  const mode = args.includes('--parc-arrete') ? 'parc-arrete' : 'normal';
  const scenarios = SCENARIOS.filter((s) => s.mode === mode);
  const fichier = path.join(DOSSIER_PREUVES, mode === 'parc-arrete' ? 'scenario-parc-arrete.txt' : 'scenarios-ajoutes.txt');

  const etat = etatRequis(mode, {
    parc: await portOccupe(SERVICES.parc.port),
    locations: await portOccupe(SERVICES.locations.port),
  });
  if (etat) {
    console.error(etat);
    process.exitCode = 2;
    return;
  }
  //  Sans la chaîne, on ne prétend pas avoir observé quoi que ce soit.
  try {
    const r = await fetch(`${jaeger}/api/v3/services`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`statut ${r.status}`);
  } catch (e) {
    console.error(`Jaeger injoignable sur ${jaeger} (${e.message}) : docker compose -f observabilite/docker-compose.yml up -d`);
    process.exitCode = 2;
    return;
  }

  const appelerRoute = ({ methode, chemin, corps }) => appeler(`${URL_LOCATIONS}${chemin}`, { methode, corps });
  //  Horloge sous la milliseconde, sur la même base que les spans (temps Unix) : à la
  //  milliseconde près, la fenêtre d'une requête peut toucher le span de la suivante.
  const maintenant = () => performance.timeOrigin + performance.now();

  const joues = [];
  for (const scenario of scenarios) {
    const ctx = {};
    if (scenario.preparer) await scenario.preparer(ctx, appelerRoute);
    const pas = [];
    for (const p of scenario.pas) {
      const debut = maintenant();
      let reponse = { statut: 0, corps: null };
      try {
        reponse = await appelerRoute(p.requete(ctx));
      } catch (e) {
        console.error(`  requête impossible (${e.message})`);
      }
      const fin = maintenant();
      p.apres?.(ctx, reponse);
      pas.push({ libelle: p.libelle(ctx), route: p.route, attendu: p.attendu, statut: reponse.statut, debut, fin, ms: fin - debut });
    }
    joues.push({ scenario, pas });
  }

  const spans = await chercherTraces(jaeger, joues.flatMap((j) => j.pas));

  const lire = (nom) => (fs.existsSync(fichierJournal(nom))
    ? lireLignes(fs.readFileSync(fichierJournal(nom), 'utf8')).lignes : []);
  const lignes = { locations: lire('locations'), parc: lire('parc') };
  //  parTrace sert seulement à compter les traces lues, pour la ligne de fin.
  const tracesLues = parTrace(spans).size;

  const sortie = [`Scénarios ajoutés (étape C1), exécution du ${new Date().toISOString()}`, ''];
  let echecs = 0;
  let requetes = 0;
  const toutes = [];
  for (const { scenario, pas } of joues) {
    const obs = pas.map((p) => {
      const lot = traceDuPas(spans, p);
      const trace = lot ? resumer(lot) : null;
      return { ...p, trace, lignes: lignesDeTrace(lignes, trace?.traceId) };
    });
    toutes.push(...obs);
    const statutsOk = obs.every((o) => o.statut === o.attendu);
    const visible = scenario.butVisible(obs);
    echecs += statutsOk && visible ? 0 : 1;
    requetes += obs.length;
    sortie.push(`${scenario.numero}. ${scenario.nom}`);
    sortie.push(`   but : ${scenario.but}`);
    sortie.push(`   signaux : ${scenario.signaux.join(', ')}`);
    sortie.push(`   ${'pas'.padEnd(34)} ${'statut'.padEnd(10)} ${'durée'.padStart(8)}  TraceId`);
    for (const o of obs) sortie.push(...imprimerPas(o));
    sortie.push(`   statuts attendus : ${statutsOk ? 'OK' : 'ECHEC'}    but visible : ${visible ? 'OK' : 'ECHEC'}`, '');
  }
  const code = codeDeSortie(toutes, echecs);
  if (code === 2) {
    //  On n'écrase pas la sortie conservée d'une exécution précédente par une exécution sans traces.
    console.log(sortie.join('\n'));
    console.error(`Jaeger n'a pas reçu les spans (aucune des ${requetes} requêtes n'a sa trace), relancer plus tard. `
      + 'Le Collector tourne-t-il ? Les services ont-ils été démarrés avec --agent ?');
    process.exitCode = 2;
    return;
  }
  const relatif = path.relative(RACINE, fichier).split(path.sep).join('/');
  sortie.push(echecs === 0
    ? `OK : ${joues.length} scénario(s), ${requetes} requêtes, buts visibles (${tracesLues} traces lues dans Jaeger).`
    : `ECHEC : ${echecs} scénario(s) sur ${joues.length} sans le statut attendu ou sans leur but visible.`);
  if (mode === 'parc-arrete') sortie.push('Relancer le parc pour la suite : node scripts/demarrer.mjs parc --agent');

  fs.mkdirSync(DOSSIER_PREUVES, { recursive: true });
  fs.writeFileSync(fichier, `${sortie.join('\n')}\n`, 'utf8');
  console.log(sortie.join('\n'));
  console.log(`Sortie conservée dans ${relatif}`);
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
