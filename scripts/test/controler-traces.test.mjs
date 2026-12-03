/**
 * Tests du contrôle des traces (points de contrôle B1, B2 et B3), sur des réponses de
 * l'API v3 de Jaeger écrites à la main au format OTLP JSON : ni Jaeger ni les
 * services n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GESTES_B3,
  OPERATION_RESTITUTION,
  SERVICE_FRONTAL,
  SPANS_MINIMUM,
  TRACERS_ATTENDUS,
  NOM_METIER,
  aplatir,
  chaineB3,
  controler,
  controlerB2,
  controlerB3,
  dedoublonner,
  inventaire,
  parTrace,
  raccourcir,
  resumerTraces,
  traceDeBoutEnBout,
  gestesCoupes,
  traceRestitution,
} from '../controler-traces.mjs';

/** Instant de référence, en nanosecondes (chaîne, comme dans OTLP JSON). */
const T0 = 1_790_000_000_000_000_000n;
const nano = (ms) => String(T0 + BigInt(ms) * 1_000_000n);

/**
 * Un span OTLP. `debut` et `duree` en millisecondes depuis T0 ; les autres
 * champs sont repris tels quels (genre et statut en nombre ou en chaîne).
 */
function span({ trace, id, parent, nom, genre = 1, statut, message, debut = 0, duree = 1, attributs = {}, evenements }) {
  return {
    traceId: trace,
    spanId: id,
    ...(parent ? { parentSpanId: parent } : {}),
    name: nom,
    kind: genre,
    startTimeUnixNano: nano(debut),
    endTimeUnixNano: nano(debut + duree),
    ...(statut === undefined ? {} : { status: { code: statut, ...(message ? { message } : {}) } }),
    attributes: enOtlp(attributs),
    ...(evenements ? {
      events: evenements.map(({ nom: n, attributs: a = {}, instant = debut }) => ({
        timeUnixNano: nano(instant), name: n, attributes: enOtlp(a),
      })),
    } : {}),
  };
}

/** Attributs OTLP : entier, décimal ou chaîne, comme Jaeger les rend. */
function enOtlp(attributs) {
  return Object.entries(attributs).map(([key, v]) => ({
    key,
    value: typeof v !== 'number' ? { stringValue: v }
      : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v },
  }));
}

/**
 * Une réponse de Jaeger : `groupes` est une liste de { service, tracer, spans }.
 * Les groupes d'un même service partagent une seule ressource.
 */
function lot(groupes) {
  const parService = new Map();
  for (const g of groupes) {
    if (!parService.has(g.service)) parService.set(g.service, []);
    parService.get(g.service).push({ scope: { name: g.tracer }, spans: g.spans });
  }
  return {
    result: {
      resourceSpans: [...parService].map(([service, scopeSpans]) => ({
        resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
        scopeSpans,
      })),
    },
  };
}

const [TOMCAT, HTTP_CLIENT, SPRING_DATA, HIBERNATE, JDBC] = TRACERS_ATTENDUS;

/**
 * Une trace de restitution conforme : 2 services, 5 tracers, `total` spans
 * (au moins 7). Avec `sansJdbc`, les spans jdbc deviennent des spans hibernate.
 * Avec `parentNavigateur`, le span SERVER de locations a un parent hors de la trace.
 */
function restitution(trace, { total = 30, debut = 0, sansJdbc = false, parentNavigateur = false, sansParc = false } = {}) {
  let n = 0;
  const id = () => `${trace}-${(n += 1)}`;
  const racine = id();
  const groupes = [];
  const ajouter = (service, tracer, s) => {
    let g = groupes.find((x) => x.service === service && x.tracer === tracer);
    if (!g) groupes.push((g = { service, tracer, spans: [] }));
    g.spans.push(s);
  };
  ajouter('locations', TOMCAT, span({
    trace, id: racine, parent: parentNavigateur ? 'navigateur-1' : undefined,
    nom: OPERATION_RESTITUTION, genre: 2, debut, duree: 500,
    attributs: { 'http.response.status_code': 200 },
  }));
  const client = id();
  ajouter('locations', HTTP_CLIENT, span({ trace, id: client, parent: racine, nom: 'POST', genre: 3, debut: debut + 10 }));
  const serviceParc = sansParc ? 'locations' : 'parc';
  ajouter(serviceParc, TOMCAT, span({ trace, id: id(), parent: client, nom: 'POST /stations/{code}/retours', genre: 2, debut: debut + 11 }));
  ajouter('locations', SPRING_DATA, span({ trace, id: id(), parent: racine, nom: 'LocationRepository.findByReference', debut: debut + 1 }));
  ajouter('locations', HIBERNATE, span({ trace, id: id(), parent: racine, nom: 'SELECT hai913i.tp3.locations.domaine.Location', debut: debut + 2 }));
  //  Le reste en spans JDBC (ou Hibernate) jusqu'au total voulu.
  while (n < total) {
    ajouter(n % 2 ? 'locations' : serviceParc, sansJdbc ? HIBERNATE : JDBC,
      span({ trace, id: id(), parent: racine, nom: 'SELECT velos', genre: 3, debut: debut + 3 + n }));
  }
  return groupes;
}

/** Bruit de démarrage : un span JDBC seul, sans span SERVER. */
const BRUIT = { service: 'parc', tracer: JDBC, spans: [span({ trace: 'bruit', id: 'b1', nom: 'CREATE table', genre: 3, debut: -1000 })] };

const SERVICES = ['jaeger-all-in-one', 'locations', 'parc'];
const echecs = (r) => r.filter((x) => !x.ok).map((x) => x.libelle);

//  aplatir

test('aplatir : une réponse seule ou une liste de réponses', () => {
  const r = lot(restitution('t1', { total: 10 }));
  assert.equal(aplatir(r).length, 10);
  assert.equal(aplatir([r, lot([BRUIT])]).length, 11);
  assert.deepEqual(aplatir({}), []);
});

test('aplatir : genre et statut en nombre', () => {
  const r = lot([{ service: 'locations', tracer: TOMCAT, spans: [
    span({ trace: 't', id: 'a', nom: 'serveur', genre: 2, statut: 2 }),
    span({ trace: 't', id: 'b', nom: 'client', genre: 3, statut: 1 }),
  ] }]);
  const [a, b] = aplatir(r);
  assert.equal(a.genre, 'SERVER');
  assert.equal(a.statut, 'ERROR');
  assert.equal(b.genre, 'CLIENT');
  assert.equal(b.statut, 'OK');
});

test('aplatir : genre et statut en chaîne SPAN_KIND_ et STATUS_CODE_', () => {
  const r = lot([{ service: 'locations', tracer: TOMCAT, spans: [
    span({ trace: 't', id: 'a', nom: 'serveur', genre: 'SPAN_KIND_SERVER', statut: 'STATUS_CODE_ERROR' }),
    span({ trace: 't', id: 'b', nom: 'client', genre: 'SPAN_KIND_CLIENT', statut: 'STATUS_CODE_UNSET' }),
  ] }]);
  const [a, b] = aplatir(r);
  assert.deepEqual([a.genre, a.statut, b.genre, b.statut], ['SERVER', 'ERROR', 'CLIENT', 'UNSET']);
});

test('aplatir : statut absent donne UNSET, parent absent donne null', () => {
  const [s] = aplatir(lot([{ service: 'parc', tracer: JDBC, spans: [span({ trace: 't', id: 'a', nom: 'x' })] }]));
  assert.equal(s.statut, 'UNSET');
  assert.equal(s.parentSpanId, null);
  assert.equal(s.genre, 'INTERNAL');
});

test('aplatir : service, tracer, durée et attributs rattachés à chaque span', () => {
  const spans = aplatir(lot(restitution('t1', { total: 10 })));
  const serveur = spans.find((s) => s.nom === OPERATION_RESTITUTION);
  assert.equal(serveur.service, 'locations');
  assert.equal(serveur.tracer, TOMCAT);
  assert.equal(serveur.fin - serveur.debut, 500);
  assert.equal(serveur.attributs['http.response.status_code'], '200');
  const cote = spans.find((s) => s.nom === 'POST /stations/{code}/retours');
  assert.equal(cote.service, 'parc');
  assert.equal(cote.tracer, TOMCAT);
  assert.equal(spans.find((s) => s.nom === 'POST').tracer, HTTP_CLIENT);
});

//  dedoublonner et parTrace

test('dedoublonner : un span reçu pour les deux services est compté une fois', () => {
  const r = lot(restitution('t1', { total: 30 }));
  //  Jaeger rend la même trace qu'on l'interroge pour locations ou pour parc.
  const spans = dedoublonner(aplatir([r, r]));
  assert.equal(spans.length, 30);
  assert.equal(parTrace(spans).get('t1').length, 30);
});

test('dedoublonner : deux spans de même spanId dans deux traces différentes restent distincts', () => {
  const a = span({ trace: 'ta', id: 'x', nom: 'a' });
  const b = span({ trace: 'tb', id: 'x', nom: 'b' });
  assert.equal(dedoublonner(aplatir(lot([{ service: 'parc', tracer: JDBC, spans: [a, b] }]))).length, 2);
});

//  traceRestitution

test("traceRestitution : trouve la trace même si le span SERVER n'est pas la racine", () => {
  const spans = aplatir(lot(restitution('t1', { parentNavigateur: true })));
  const trace = traceRestitution(spans);
  assert.equal(trace.length, 30);
  assert.equal(trace.find((s) => s.nom === OPERATION_RESTITUTION).parentSpanId, 'navigateur-1');
});

test("traceRestitution : prend la plus récente quand il y en a deux", () => {
  const spans = aplatir([
    lot(restitution('recente', { debut: 60_000, total: 26 })),
    lot(restitution('ancienne', { debut: 0, total: 30 })),
  ]);
  const trace = traceRestitution(spans);
  assert.equal(trace[0].traceId, 'recente');
  assert.ok(trace.every((s) => s.traceId === 'recente'));
  //  L'ordre des réponses ne change rien.
  const inverse = aplatir([lot(restitution('ancienne', { debut: 0 })), lot(restitution('recente', { debut: 60_000 }))]);
  assert.equal(traceRestitution(inverse)[0].traceId, 'recente');
});

test("traceRestitution : rend une liste vide s'il n'y a pas de restitution", () => {
  assert.deepEqual(traceRestitution(aplatir(lot([BRUIT]))), []);
  assert.deepEqual(traceRestitution([]), []);
});

test('traceRestitution : un span CLIENT du même nom ne suffit pas', () => {
  const s = span({ trace: 'c', id: 'c1', nom: OPERATION_RESTITUTION, genre: 3 });
  assert.deepEqual(traceRestitution(aplatir(lot([{ service: 'locations', tracer: HTTP_CLIENT, spans: [s] }]))), []);
});

//  controler

test('controler : une restitution conforme passe tous les contrôles', () => {
  const spans = dedoublonner(aplatir([lot([...restitution('t1'), BRUIT]), lot(restitution('t1'))]));
  const r = controler({ services: SERVICES, spans });
  assert.deepEqual(echecs(r), []);
  //  2 services, trace, seuil, deux services traversés, 5 tracers.
  assert.equal(r.length, 2 + 3 + TRACERS_ATTENDUS.length);
});

test('controler : un tracer jdbc manquant est nommé dans les échecs', () => {
  const spans = aplatir(lot(restitution('t1', { sansJdbc: true })));
  assert.deepEqual(echecs(controler({ services: SERVICES, spans })), ['restitution : tracer io.opentelemetry.jdbc']);
});

test(`controler : ${SPANS_MINIMUM - 1} spans font échouer le seuil, ${SPANS_MINIMUM} le passent`, () => {
  const juste = aplatir(lot(restitution('t1', { total: SPANS_MINIMUM })));
  assert.deepEqual(echecs(controler({ services: SERVICES, spans: juste })), []);
  const court = aplatir(lot(restitution('t1', { total: SPANS_MINIMUM - 1 })));
  const r = controler({ services: SERVICES, spans: court });
  assert.deepEqual(echecs(r), [`restitution : au moins ${SPANS_MINIMUM} spans`]);
  assert.equal(r.find((x) => !x.ok).obtenu, SPANS_MINIMUM - 1);
});

test('controler : le service parc absent de Jaeger et de la trace fait échouer', () => {
  const spans = aplatir(lot(restitution('t1', { sansParc: true })));
  const r = echecs(controler({ services: ['locations'], spans }));
  assert.ok(r.includes('Jaeger connaît le service « parc »'));
  assert.ok(r.includes('restitution : locations et parc traversés'));
});

test('controler : aucune trace de restitution donne des échecs, sans exception', () => {
  const r = controler({ services: [], spans: aplatir(lot([BRUIT])) });
  const e = echecs(r);
  assert.ok(e.includes('une trace de restitution existe'));
  assert.ok(e.includes(`restitution : au moins ${SPANS_MINIMUM} spans`));
  assert.equal(r.find((x) => x.libelle === 'une trace de restitution existe').obtenu, 'aucune');
  assert.equal(e.length, r.length);
});

//  inventaire, resumerTraces et raccourcir

test('raccourcir : les noms de classes qualifiés perdent leur paquet', () => {
  assert.equal(raccourcir('SELECT hai913i.tp3.parc.domaine.Velo'), 'SELECT Velo');
  assert.equal(raccourcir('POST /locations/{reference}/restitution'), 'POST /locations/{reference}/restitution');
});

test("resumerTraces : le bruit de démarrage est compté à part, hors des traces de requêtes", () => {
  const spans = dedoublonner(aplatir([lot([...restitution('t1', { debut: 100 }), BRUIT]), lot(restitution('t2', { debut: 0, total: 8 }))]));
  const { scenarios, bruit } = resumerTraces(spans);
  assert.equal(bruit, 1);
  assert.deepEqual(scenarios.map((s) => s.traceId), ['t2', 't1']);
  assert.ok(!scenarios.some((s) => s.traceId === 'bruit'));
  const t1 = scenarios[1];
  assert.equal(t1.operation, `locations ${OPERATION_RESTITUTION}`);
  assert.equal(t1.spans, 30);
  assert.equal(t1.services, 2);
  assert.equal(t1.erreurs, 0);
  assert.equal(t1.code, '200');
});

test("inventaire : une ligne par service, tracer et genre, opérations raccourcies et triées", () => {
  const spans = aplatir(lot([...restitution('t1'), BRUIT]));
  const lignes = inventaire(spans);
  const cles = lignes.map((l) => `${l.service}|${l.tracer}|${l.genre}`);
  assert.deepEqual(cles, [...cles].sort((a, b) => a.localeCompare(b)));
  assert.equal(new Set(cles).size, cles.length);
  const hib = lignes.find((l) => l.tracer === HIBERNATE);
  assert.deepEqual(hib.operations, ['SELECT Location']);
  const jdbcParc = lignes.find((l) => l.service === 'parc' && l.tracer === JDBC);
  assert.deepEqual(jdbcParc.operations, ['CREATE table', 'SELECT velos']);
});

//  aplatir, ajouts de B2

test('aplatir : description du statut et événements, avec leur instant et leurs attributs', () => {
  const r = lot([{ service: 'parc', tracer: 'hai913i.tp3.parc', spans: [
    span({ trace: 't', id: 'a', nom: 'parc.consolidation_indice', statut: 'STATUS_CODE_ERROR', message: 'station_introuvable',
      debut: 10, duree: 20, evenements: [{ nom: 'parc.velos_lus', instant: 18, attributs: { 'parc.velos_consolides': 4 } }] }),
    span({ trace: 't', id: 'b', nom: 'x', attributs: { 'location.montant': 1.05 } }),
  ] }]);
  const [a, b] = aplatir(r);
  assert.equal(a.message, 'station_introuvable');
  //  L'instant est en millisecondes, sur la même base que debut et fin : 8 ms après le début du span.
  assert.deepEqual(a.evenements, [{ nom: 'parc.velos_lus', instant: a.debut + 8, attributs: { 'parc.velos_consolides': '4' } }]);
  assert.ok(a.evenements[0].instant > a.debut && a.evenements[0].instant < a.fin);
  assert.equal(b.message, '');
  assert.deepEqual(b.evenements, []);
  assert.equal(b.attributs['location.montant'], 1.05);
});

//  controlerB2

const LOCATIONS = 'hai913i.tp3.locations';
const PARC = 'hai913i.tp3.parc';
const ANNOTATIONS = 'io.opentelemetry.opentelemetry-instrumentation-annotations-1.16';

/**
 * Une fenêtre réduite qui passe les six contrôles B2 : un rapport, une ouverture
 * réussie, une restitution, un refus du parc (409) et un abonné refusé (401).
 * Chaque option casse un seul contrôle.
 */
function fenetreB2({
  consolidationSansParent = false,
  consolidationSansEvenement = false,
  stationSaisie = false,
  ouvertureSansAbonne = false,
  ouvertureSansClient = false,
  ouvertureSousAutreServeur = false,
  restitutionSansMontant = false,
  sansRefusParc = false,
  verificationSansErreur = false,
  nomEnRoute = false,
  sansEvenementRetrait = false,
} = {}) {
  const groupes = [];
  const ajouter = (service, tracer, s) => {
    let g = groupes.find((x) => x.service === service && x.tracer === tracer);
    if (!g) groupes.push((g = { service, tracer, spans: [] }));
    g.spans.push(s);
  };

  //  Rapport : SERVER du parc, puis la consolidation et son événement de lecture.
  ajouter('parc', TOMCAT, span({ trace: 'rap', id: 'r1', nom: 'GET /stations/{code}/indice-rotation', genre: 2 }));
  ajouter('parc', PARC, span({
    trace: 'rap', id: 'r2', parent: consolidationSansParent ? undefined : 'r1', nom: 'parc.consolidation_indice',
    attributs: { 'parc.station': stationSaisie ? 'ST-ZXVOLETANDEM' : 'ST-COMEDIE', 'parc.velos_consolides': 8 },
    evenements: consolidationSansEvenement ? [] : [{ nom: 'parc.velos_lus', attributs: { 'parc.velos_consolides': 8 } }],
  }));

  //  Ouverture réussie : SERVER, span manuel, vérification et appel au parc pour enfants.
  ajouter('locations', TOMCAT, span({
    trace: 'ouv', id: 'o1', nom: ouvertureSousAutreServeur ? 'POST /locations/{reference}/restitution' : 'POST /locations', genre: 2,
  }));
  ajouter('locations', LOCATIONS, span({
    trace: 'ouv', id: 'o2', parent: 'o1', nom: nomEnRoute ? 'POST /locations' : 'location.ouverture',
    attributs: { 'location.reference': 'L-0001', 'location.station_depart': 'ST-COMEDIE' },
  }));
  if (!ouvertureSansAbonne) {
    ajouter('locations', ANNOTATIONS, span({ trace: 'ouv', id: 'o3', parent: 'o2', nom: 'abonne.verification' }));
  }
  if (!ouvertureSansClient) {
    ajouter('locations', HTTP_CLIENT, span({ trace: 'ouv', id: 'o4', parent: 'o2', nom: 'POST', genre: 3 }));
  }

  //  Restitution.
  ajouter('locations', LOCATIONS, span({
    trace: 'res', id: 's1', nom: 'location.restitution',
    attributs: restitutionSansMontant
      ? { 'location.reference': 'L-0001' }
      : { 'location.reference': 'L-0001', 'location.duree_minutes': 1, 'location.montant': 1.05 },
  }));

  //  Scénario 3 : refus du parc, avec l'événement sur le SERVER du retrait.
  ajouter('locations', LOCATIONS, span({
    trace: 'r409', id: 'g1', nom: 'location.ouverture', statut: 2,
    message: sansRefusParc ? 'parc_indisponible' : 'mouvement_refuse',
    attributs: { 'location.motif': 'mouvement_refuse', 'location.station': 'ST-GARE' },
  }));
  ajouter('parc', TOMCAT, span({
    trace: 'r409', id: 'g2', nom: 'POST /stations/{code}/retrait', genre: 2,
    evenements: sansEvenementRetrait ? [] : [{
      nom: 'parc.mouvement_refuse',
      attributs: { 'parc.station': 'ST-GARE', 'parc.operation': 'retrait', 'parc.motif': 'aucun_velo' },
    }],
  }));

  //  Scénario 5 : abonné refusé, la vérification en ERROR (posé par l'agent).
  ajouter('locations', LOCATIONS, span({
    trace: 'r401', id: 'a1', nom: 'location.ouverture', statut: 2, message: 'abonne_refuse',
    attributs: { 'location.motif': 'abonne_refuse' },
  }));
  ajouter('locations', ANNOTATIONS, span({
    trace: 'r401', id: 'a2', parent: 'a1', nom: 'abonne.verification', statut: verificationSansErreur ? undefined : 2,
  }));
  return aplatir(lot(groupes));
}

const LIBELLES_B2 = controlerB2(fenetreB2()).map((r) => r.libelle);
const echecB2 = (options) => echecs(controlerB2(fenetreB2(options)));

test('controlerB2 : la fenêtre réduite passe les six contrôles', () => {
  const r = controlerB2(fenetreB2());
  assert.equal(r.length, 6);
  assert.deepEqual(echecs(r), []);
});

test('controlerB2 : contrôle 1, consolidation sans parent, sans événement ou à station saisie', () => {
  for (const option of ['consolidationSansParent', 'consolidationSansEvenement', 'stationSaisie']) {
    assert.deepEqual(echecB2({ [option]: true }), [LIBELLES_B2[0]], option);
  }
});

test('controlerB2 : contrôle 2, ouverture sans vérification, sans CLIENT ou sous un autre SERVER', () => {
  for (const option of ['ouvertureSansAbonne', 'ouvertureSansClient', 'ouvertureSousAutreServeur']) {
    assert.deepEqual(echecB2({ [option]: true }), [LIBELLES_B2[1]], option);
  }
});

test('controlerB2 : contrôle 3, restitution sans montant ni durée', () => {
  assert.deepEqual(echecB2({ restitutionSansMontant: true }), [LIBELLES_B2[2]]);
});

test('controlerB2 : contrôle 4, refus du parc absent ou vérification de l abonné sans ERROR', () => {
  assert.deepEqual(echecB2({ sansRefusParc: true }), [LIBELLES_B2[3]]);
  const r = controlerB2(fenetreB2({ verificationSansErreur: true }));
  assert.deepEqual(echecs(r), [LIBELLES_B2[3]]);
  assert.equal(r[3].obtenu, 'mouvement_refuse : 1, abonne_refuse : 0');
});

test('controlerB2 : contrôle 5, un nom de route sur nos tracers est nommé dans l échec', () => {
  const r = controlerB2(fenetreB2({ nomEnRoute: true }));
  //  Le span manuel renommé n'est plus une ouverture : le contrôle 2 échoue aussi.
  assert.deepEqual(echecs(r), [LIBELLES_B2[1], LIBELLES_B2[4]]);
  assert.equal(r[4].obtenu, 'POST /locations');
});

test('controlerB2 : contrôle 5, aucun span de nos tracers fait échouer', () => {
  const r = controlerB2(aplatir(lot([BRUIT])));
  assert.equal(r[4].ok, false);
  assert.equal(r[4].obtenu, 'aucun span de nos tracers');
  //  Sur une fenêtre sans aucun span manuel, les six échouent, sans exception.
  assert.equal(echecs(r).length, 6);
});

test('controlerB2 : contrôle 6, retrait refusé sans événement du parc', () => {
  assert.deepEqual(echecB2({ sansEvenementRetrait: true }), [LIBELLES_B2[5]]);
});

test('controlerB2 : le parent est cherché dans la même trace', () => {
  //  Même spanId de parent, mais dans une autre trace : ce n'est pas le parent.
  const spans = fenetreB2().map((s) => (s.nom === 'GET /stations/{code}/indice-rotation' ? { ...s, traceId: 'autre' } : s));
  assert.deepEqual(echecs(controlerB2(spans)), [LIBELLES_B2[0]]);
});

test('NOM_METIER : des noms métier, jamais une route ni une majuscule', () => {
  for (const nom of ['parc.consolidation_indice', 'location.ouverture', 'abonne.verification', 'geste.voir_rapport']) {
    assert.match(nom, NOM_METIER);
  }
  for (const nom of ['POST /locations', 'geste', 'Location.ouverture', 'location.L-0001', 'location.ouverture/']) {
    assert.doesNotMatch(nom, NOM_METIER);
  }
});

//  controler, règle de B1 corrigée en B3

const FRONTAL = 'hai913i.tp3.frontal';
const FETCH = '@opentelemetry/browser-instrumentation/fetch';

test('controler : une restitution partie du navigateur, sur trois services, passe les contrôles B1', () => {
  const groupes = restitution('t1', { parentNavigateur: true });
  groupes.push({ service: SERVICE_FRONTAL, tracer: FETCH, spans: [
    span({ trace: 't1', id: 'navigateur-1', nom: 'POST', genre: 3, debut: -1 }),
  ] });
  const spans = aplatir(lot(groupes));
  assert.deepEqual(echecs(controler({ services: [...SERVICES, SERVICE_FRONTAL], spans })), []);
});

//  controlerB3

/**
 * Une trace de bout en bout réduite qui passe les six contrôles B3 : le geste, ses
 * trois requêtes, l'ouverture dans les locations, le retrait dans le parc et une
 * requête SQL. Chaque option casse un contrôle.
 */
function fenetreB3({
  trace = 'b3',
  debut = 0,
  nomGeste = 'geste.louer',
  gesteSeul = false,
  clientSansParent = false,
  sansJdbc = false,
  parcSousInterne = false,
  rechargementHorsGeste = false,
} = {}) {
  const groupes = [];
  const ajouter = (service, tracer, s) => {
    let g = groupes.find((x) => x.service === service && x.tracer === tracer);
    if (!g) groupes.push((g = { service, tracer, spans: [] }));
    g.spans.push(s);
  };
  const id = (n) => `${trace}-${n}`;
  ajouter(SERVICE_FRONTAL, FRONTAL, span({ trace, id: id('g'), nom: nomGeste, debut, duree: 60 }));
  if (gesteSeul) return groupes;

  //  Le POST du geste, jusqu'au SQL du parc.
  ajouter(SERVICE_FRONTAL, FETCH, span({
    trace, id: id('c1'), parent: clientSansParent ? undefined : id('g'), nom: 'POST', genre: 3, debut: debut + 1,
  }));
  ajouter('locations', TOMCAT, span({ trace, id: id('s1'), parent: id('c1'), nom: 'POST /locations', genre: 2, debut: debut + 2 }));
  ajouter('locations', LOCATIONS, span({ trace, id: id('m1'), parent: id('s1'), nom: 'location.ouverture', debut: debut + 3 }));
  ajouter('locations', HTTP_CLIENT, span({ trace, id: id('c2'), parent: id('m1'), nom: 'POST', genre: 3, debut: debut + 4 }));
  ajouter('parc', TOMCAT, span({
    trace, id: id('s2'), parent: parcSousInterne ? id('m1') : id('c2'), nom: 'POST /stations/{code}/retrait', genre: 2, debut: debut + 5,
  }));
  ajouter('parc', HIBERNATE, span({ trace, id: id('h1'), parent: id('s2'), nom: 'Session.find hai913i.tp3.parc.domaine.Station', debut: debut + 6 }));
  if (!sansJdbc) {
    ajouter('parc', JDBC, span({ trace, id: id('q1'), parent: id('h1'), nom: 'SELECT parc.station', genre: 3, debut: debut + 7 }));
  }

  //  Les deux GET du rechargement, après les await du geste.
  const autre = rechargementHorsGeste ? `${trace}-perdue` : trace;
  ajouter(SERVICE_FRONTAL, FETCH, span({
    trace: autre, id: id('c3'), parent: rechargementHorsGeste ? undefined : id('g'), nom: 'GET', genre: 3, debut: debut + 10,
  }));
  ajouter('locations', TOMCAT, span({ trace: autre, id: id('s3'), parent: id('c3'), nom: 'GET /stations', genre: 2, debut: debut + 11 }));
  ajouter(SERVICE_FRONTAL, FETCH, span({ trace, id: id('c4'), parent: id('g'), nom: 'GET', genre: 3, debut: debut + 20 }));
  ajouter('locations', TOMCAT, span({ trace, id: id('s4'), parent: id('c4'), nom: 'GET /locations', genre: 2, debut: debut + 21 }));
  return groupes;
}

const SERVICES_B3 = ['locations', 'parc', SERVICE_FRONTAL];
const LIBELLES_B3 = controlerB3({ services: SERVICES_B3, spans: aplatir(lot(fenetreB3())) }).map((r) => r.libelle);
const echecB3 = (options, services = SERVICES_B3) =>
  echecs(controlerB3({ services, spans: aplatir(lot(fenetreB3(options))) }));

test('controlerB3 : la trace réduite passe les six contrôles', () => {
  const r = controlerB3({ services: SERVICES_B3, spans: aplatir(lot(fenetreB3())) });
  assert.equal(r.length, 6);
  assert.deepEqual(echecs(r), []);
  assert.equal(r[1].obtenu, 'b3');
});

test('controlerB3 : contrôle 1, le frontal inconnu de Jaeger', () => {
  assert.deepEqual(echecB3({}, ['locations', 'parc']), [LIBELLES_B3[0]]);
});

test('controlerB3 : un geste seul, sans requête propagée, fait échouer les cinq autres sans exception', () => {
  const r = controlerB3({ services: SERVICES_B3, spans: aplatir(lot(fenetreB3({ gesteSeul: true }))) });
  assert.deepEqual(echecs(r), LIBELLES_B3.slice(1));
  assert.equal(r[1].obtenu, 'aucune');
  assert.equal(r[2].obtenu, 'aucune trace de bout en bout');
});

test('controlerB3 : scénarios Node seuls, sans service du frontal ni geste, les six échouent', () => {
  const r = controlerB3({ services: ['locations', 'parc'], spans: aplatir(lot(restitution('t1'))) });
  assert.equal(echecs(r).length, 6);
});

test('controlerB3 : contrôles 3 et 6, une requête du navigateur sans parent', () => {
  assert.deepEqual(echecB3({ clientSansParent: true }), [LIBELLES_B3[2], LIBELLES_B3[5]]);
});

test('controlerB3 : contrôle 4, un SERVER du parc sous un span interne', () => {
  assert.deepEqual(echecB3({ parcSousInterne: true }), [LIBELLES_B3[3]]);
});

test('controlerB3 : contrôle 5, pas de requête SQL', () => {
  assert.deepEqual(echecB3({ sansJdbc: true }), [LIBELLES_B3[4]]);
});

test('controlerB3 : contrôle 6, une requête du rechargement partie sur une autre trace', () => {
  const r = controlerB3({ services: SERVICES_B3, spans: aplatir(lot(fenetreB3({ rechargementHorsGeste: true }))) });
  assert.deepEqual(echecs(r), [LIBELLES_B3[5]]);
  assert.equal(r[5].obtenu, '2 requête(s) sur au moins 3 attendues, dont 0 hors du geste');
});

test('traceDeBoutEnBout : prend le geste le plus récent qui traverse les trois services', () => {
  const spans = aplatir([
    lot(fenetreB3({ trace: 'ancienne', debut: 0, nomGeste: 'geste.rendre' })),
    lot(fenetreB3({ trace: 'recente', debut: 1000 })),
    lot(fenetreB3({ trace: 'cassee', debut: 2000, gesteSeul: true })),
  ]);
  const t = traceDeBoutEnBout(spans);
  assert.equal(t.geste.traceId, 'recente');
  assert.ok(t.spans.every((s) => s.traceId === 'recente'));
});

test('gestesCoupes : signale le geste plus récent dont la propagation est cassée, pas les anciens', () => {
  const spans = aplatir([
    lot(fenetreB3({ trace: 'ancienne-cassee', debut: 0, gesteSeul: true })),
    lot(fenetreB3({ trace: 'recente', debut: 1000 })),
    lot(fenetreB3({ trace: 'cassee', debut: 2000, gesteSeul: true })),
  ]);
  const bout = traceDeBoutEnBout(spans);
  assert.deepEqual(gestesCoupes(spans, bout).map((g) => g.traceId), ['cassee']);
  assert.deepEqual(gestesCoupes(aplatir(lot(fenetreB3())), traceDeBoutEnBout(aplatir(lot(fenetreB3())))), []);
});

test('traceDeBoutEnBout : un geste refusé plus récent (ERROR) ne remplace pas le dernier geste réussi', () => {
  const groupes = fenetreB3({ trace: 'refuse', debut: 1000 });
  groupes[0].spans[0].status = { code: 2, message: 'refus-du-service' };
  const spans = aplatir([lot(fenetreB3({ trace: 'reussi', debut: 0 })), lot(groupes)]);
  assert.equal(traceDeBoutEnBout(spans).geste.traceId, 'reussi');
});

test('traceDeBoutEnBout : seuls louer et rendre comptent, rafraichir et voir_rapport ne vont pas au SQL du parc', () => {
  assert.deepEqual(GESTES_B3, ['geste.louer', 'geste.rendre']);
  assert.equal(traceDeBoutEnBout(aplatir(lot(fenetreB3({ nomGeste: 'geste.rafraichir' })))), null);
});

test('chaineB3 : du geste au SQL, en passant les deux frontières', () => {
  const chaine = chaineB3(traceDeBoutEnBout(aplatir(lot(fenetreB3()))));
  assert.deepEqual(chaine.map((s) => s.spanId), ['b3-g', 'b3-c1', 'b3-s1', 'b3-m1', 'b3-c2', 'b3-s2', 'b3-h1', 'b3-q1']);
  assert.deepEqual(chaine.map((s) => s.service), [
    SERVICE_FRONTAL, SERVICE_FRONTAL, 'locations', 'locations', 'locations', 'parc', 'parc', 'parc',
  ]);
  //  Chaque span a pour parent le précédent.
  for (let i = 1; i < chaine.length; i++) assert.equal(chaine[i].parentSpanId, chaine[i - 1].spanId);
});

test('chaineB3 : sans requête SQL, la chaîne est vide', () => {
  assert.deepEqual(chaineB3(traceDeBoutEnBout(aplatir(lot(fenetreB3({ sansJdbc: true }))))), []);
});

test('resumerTraces : une trace partie du navigateur commence par le nom du geste', () => {
  const { scenarios } = resumerTraces(aplatir(lot(fenetreB3())));
  assert.equal(scenarios.length, 1);
  assert.equal(scenarios[0].operation, 'geste.louer > locations POST /locations');
  assert.equal(scenarios[0].services, 3);
});
