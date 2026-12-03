/**
 * Tests du diagnostic de la lenteur et de l'échec (étape C2), sur des traces écrites
 * à la main au format d'aplatir(), avec les tracers que l'agent et notre code
 * produisent réellement : ni Jaeger ni les services n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  COUCHES, arbre, codeDeSortie, conclureEchec, conclureLenteur, coucheDe, decomposerConsolidation,
  expurger, analyserLenteur, operationsDominantes, origineEchec, partBase, planDesPas, preuvesEchec,
  racineDe, repartition, tempsPropre, vueAgentSeul,
} from '../diagnostiquer.mjs';
import { aplatir } from '../controler-traces.mjs';
import { ROUTES } from '../scenarios-ajoutes.mjs';
import { ADRESSE, SECRET } from '../requetes-hostiles.mjs';

const TOMCAT = 'io.opentelemetry.tomcat-10.0';
const CLIENT_HTTP = 'io.opentelemetry.java-http-client';
const SPRING_DATA = 'io.opentelemetry.spring-data-1.8';
const HIBERNATE = 'io.opentelemetry.hibernate-6.0';
const JDBC = 'io.opentelemetry.jdbc';
const PARC = 'hai913i.tp3.parc';
const LOCATIONS = 'hai913i.tp3.locations';
const ANNOTATIONS = 'io.opentelemetry.opentelemetry-instrumentation-annotations-1.16';

const T1 = '435dcd9f0557c4fe67d1b96f09a6bd90';
const T2 = 'c7691658aadb7db152d15d126bf5fd25';

/** Un identifiant de span bien formé (16 chiffres hexadécimaux). */
const id = (n) => n.toString(16).padStart(16, '0');

/** Un span déjà aplati, comme le rend aplatir(). */
const span = (champs) => ({
  traceId: T1, spanId: id(99), parentSpanId: null, nom: 'x', genre: 'INTERNAL', service: 'locations', tracer: TOMCAT,
  statut: 'UNSET', message: '', debut: 1000, fin: 1001, attributs: {}, evenements: [], ...champs,
});

/**
 * Une trace de rapport, sur le modèle de celles que Jaeger rend : la racine des locations,
 * l'appel au parc, la consolidation et ses deux lectures, puis le comptage des locations.
 * `count` est la durée de LocationJpa.countByCodeDepart : 2 ms à chaud, 120 ms à froid.
 */
function traceRapport({ traceId = T1, velos = 5, count = 2 } = {}) {
  const fin = 1511 + count + 7;
  return [
    span({ traceId, spanId: id(1), genre: 'SERVER', nom: ROUTES.rapport, debut: 1000, fin }),
    span({ traceId, spanId: id(2), parentSpanId: id(1), tracer: SPRING_DATA, nom: 'LocationJpa.findById', debut: 1000.6, fin: 1001.9 }),
    span({ traceId, spanId: id(3), parentSpanId: id(2), tracer: HIBERNATE, nom: 'Session.find hai913i.tp3.locations.depot.jpa.LocationEntite', debut: 1000.9, fin: 1001.6 }),
    span({ traceId, spanId: id(4), parentSpanId: id(3), genre: 'CLIENT', tracer: JDBC, nom: 'SELECT locations.location', debut: 1001.3, fin: 1001.5 }),
    span({ traceId, spanId: id(5), parentSpanId: id(1), genre: 'CLIENT', tracer: CLIENT_HTTP, nom: 'GET', debut: 1002.3, fin: 1510.3,
      attributs: { 'server.port': '8081' } }),
    span({ traceId, spanId: id(6), parentSpanId: id(5), genre: 'SERVER', service: 'parc', nom: 'GET /stations/{code}/indice-rotation', debut: 1003.2, fin: 1509.2 }),
    span({ traceId, spanId: id(7), parentSpanId: id(6), service: 'parc', tracer: PARC, nom: 'parc.consolidation_indice', debut: 1003.7, fin: 1507.9,
      attributs: { 'parc.station': velos === 5 ? 'ST-COMEDIE' : 'ST-MOSSON', 'parc.velos_consolides': String(velos) },
      evenements: [{ nom: 'parc.velos_lus', instant: 1008.3, attributs: { 'parc.velos_consolides': String(velos) } }] }),
    span({ traceId, spanId: id(8), parentSpanId: id(7), service: 'parc', tracer: SPRING_DATA, nom: 'StationJpa.findById', debut: 1003.8, fin: 1004.8 }),
    span({ traceId, spanId: id(9), parentSpanId: id(8), service: 'parc', genre: 'CLIENT', tracer: JDBC, nom: 'SELECT parc.station', debut: 1004.2, fin: 1004.4 }),
    span({ traceId, spanId: id(10), parentSpanId: id(7), service: 'parc', tracer: SPRING_DATA, nom: 'VeloJpa.findByCodeStationOrderByIdentifiantAsc', debut: 1004.9, fin: 1005.7 }),
    span({ traceId, spanId: id(11), parentSpanId: id(10), service: 'parc', genre: 'CLIENT', tracer: JDBC, nom: 'SELECT parc.velo', debut: 1005.2, fin: 1005.4 }),
    span({ traceId, spanId: id(12), parentSpanId: id(1), tracer: SPRING_DATA, nom: 'LocationJpa.countByCodeDepart', debut: 1511, fin: 1511 + count }),
    span({ traceId, spanId: id(13), parentSpanId: id(12), genre: 'CLIENT', tracer: JDBC, nom: 'SELECT locations.location', debut: 1511.2, fin: 1511.7 }),
  ];
}

/**
 * Une ouverture refusée, sur le modèle des traces réelles. `cas` choisit le refus :
 * 503 (ST-PEYROU hors service), 409 (ST-GARE sans vélo), 401 (mauvais mot de passe),
 * ou connexion (le parc arrêté, ConnectException sur le CLIENT).
 */
function traceEchec(cas, traceId = T2) {
  const erreurParc = cas === '503';
  const motif = { 503: 'parc_indisponible', 409: 'mouvement_refuse', 401: 'abonne_refuse', connexion: 'parc_injoignable' }[cas];
  const enCause = cas === '401' ? 'locations' : 'parc';
  const lot = [
    span({ traceId, spanId: id(1), genre: 'SERVER', nom: ROUTES.ouvrir, statut: cas === '503' || cas === 'connexion' ? 'ERROR' : 'UNSET', debut: 2000, fin: 2010 }),
    span({ traceId, spanId: id(2), parentSpanId: id(1), tracer: LOCATIONS, nom: 'location.ouverture', statut: 'ERROR', message: motif, debut: 2000.9, fin: 2008,
      attributs: { 'location.etape': cas === '401' ? 'abonne' : 'retrait_parc', 'location.motif': motif, 'location.service_en_cause': enCause } }),
    span({ traceId, spanId: id(3), parentSpanId: id(2), tracer: ANNOTATIONS, nom: 'abonne.verification', statut: cas === '401' ? 'ERROR' : 'UNSET', debut: 2001, fin: 2001.5,
      evenements: cas === '401' ? [{ nom: 'exception', instant: 2001.4, attributs: { 'exception.type': 'AbonneRefuse', 'exception.message': 'texte libre' } }] : [] }),
  ];
  if (cas === '401') return lot;
  lot.push(span({ traceId, spanId: id(4), parentSpanId: id(2), genre: 'CLIENT', tracer: CLIENT_HTTP, nom: 'POST', statut: 'ERROR', debut: 2001.6, fin: 2007,
    attributs: { 'error.type': cas === 'connexion' ? 'java.net.ConnectException' : cas, 'server.port': '8081', 'server.address': 'localhost' } }));
  if (cas === 'connexion') return lot;
  lot.push(
    span({ traceId, spanId: id(5), parentSpanId: id(4), genre: 'SERVER', service: 'parc', nom: 'POST /stations/{code}/retrait', statut: erreurParc ? 'ERROR' : 'UNSET',
      debut: 2002.5, fin: 2006.3, attributs: erreurParc ? { 'error.type': '503' } : {},
      evenements: [{ nom: 'parc.mouvement_refuse', instant: 2005.2,
        attributs: { 'parc.motif': erreurParc ? 'station_hors_service' : 'aucun_velo', 'parc.operation': 'retrait' } }] }),
    span({ traceId, spanId: id(6), parentSpanId: id(5), service: 'parc', tracer: SPRING_DATA, nom: 'StationJpa.findById', debut: 2003, fin: 2004 }),
  );
  return lot;
}

/** Les lignes de journal d'un 503 : location.echec dans location.ouverture, parc.mouvement_refuse dans le SERVER du parc. */
const lignes503 = ({ spanEchec = id(2), enCause = 'parc' } = {}) => ({
  locations: [
    { message: 'location.echec', level: 'WARN', trace_id: T2, span_id: spanEchec, 'location.operation': 'ouverture',
      'location.etape': 'retrait_parc', 'location.motif': 'parc_indisponible', 'location.service_en_cause': enCause, stack_trace: 'pile\nde\ntrois' },
    { message: 'location.ouverte', level: 'INFO', trace_id: T1, span_id: id(2) },
  ],
  parc: [{ message: 'parc.mouvement_refuse', level: 'WARN', trace_id: T2, span_id: id(5), 'parc.motif': 'station_hors_service' }],
});

const proche = (a, b, ecart = 1e-6) => assert.ok(Math.abs(a - b) < ecart, `${a} au lieu de ${b}`);

test('coucheDe : chaque tracer réel donne sa couche, nos spans manuels compris', () => {
  const couche = (tracer) => coucheDe({ tracer });
  assert.equal(couche(TOMCAT), COUCHES.http);
  assert.equal(couche(CLIENT_HTTP), COUCHES.client);
  assert.equal(couche(SPRING_DATA), COUCHES.depot);
  assert.equal(couche(HIBERNATE), COUCHES.orm);
  assert.equal(couche(JDBC), COUCHES.sql);
  assert.equal(couche(PARC), COUCHES.metier);
  assert.equal(couche(LOCATIONS), COUCHES.metier);
  assert.equal(couche(ANNOTATIONS), COUCHES.metier);
  assert.equal(couche('io.opentelemetry.netty-4.1'), COUCHES.autre);
});

test('tempsPropre : enfants qui se chevauchent comptés une fois, débordement rogné, jamais négatif', () => {
  const lot = [
    span({ spanId: id(1), debut: 0, fin: 100 }),
    span({ spanId: id(2), parentSpanId: id(1), debut: 10, fin: 40 }),
    span({ spanId: id(3), parentSpanId: id(1), debut: 30, fin: 50 }),
    span({ spanId: id(4), parentSpanId: id(1), debut: 90, fin: 130 }),
    span({ spanId: id(5), parentSpanId: id(4), debut: 80, fin: 140 }),
  ];
  const propres = tempsPropre(lot);
  //  Union [10, 50] et [90, 100] : 50 ms couvertes sur 100.
  assert.equal(propres.get(id(1)), 50);
  assert.equal(propres.get(id(2)), 30);
  //  L'enfant déborde des deux côtés : rogné à [90, 130], il couvre tout son parent.
  assert.equal(propres.get(id(4)), 0);
  assert.equal(propres.get(id(5)), 60);
  assert.ok([...propres.values()].every((ms) => ms >= 0));
});

test('repartition : la somme des temps propres vaut la racine, et le parc métier en fait plus de 90 %', () => {
  const lot = traceRapport();
  assert.equal(racineDe(lot).nom, ROUTES.rapport);
  const r = repartition(lot);
  assert.equal(r.total, 520);
  proche(r.somme, r.total);
  proche(r.ecart, 0);
  const [premiere] = r.lignes;
  assert.deepEqual([premiere.service, premiere.couche], ['parc', COUCHES.metier]);
  proche(premiere.ms, 502.4);
  assert.ok(premiere.part > 0.9);
  assert.ok(partBase(r) > 0 && partBase(r) < 0.05);
  assert.equal(repartition([span({ genre: 'INTERNAL' })]), null);
});

test('operationsDominantes : la consolidation seule à chaud ; à froid, countByCodeDepart la rejoint', () => {
  const chaud = operationsDominantes(traceRapport());
  assert.deepEqual(chaud.map((d) => d.nom), ['parc.consolidation_indice']);
  proche(chaud[0].part, 502.4 / 520);
  const froid = operationsDominantes(traceRapport({ count: 120 }));
  assert.deepEqual(froid.map((d) => d.nom), ['parc.consolidation_indice', 'LocationJpa.countByCodeDepart']);
  assert.ok(froid[0].part < 0.8 && froid[1].cumul >= 0.8);
  assert.ok(operationsDominantes(traceRapport(), 0.99).length > 1);
});

test('decomposerConsolidation : lecture jusqu\'à parc.velos_lus, puis rien ; null sans événement ni span', () => {
  const c = decomposerConsolidation(traceRapport());
  proche(c.total, 504.2);
  proche(c.lecture, 4.6);
  proche(c.apres, 499.6);
  proche(c.sql, 1.8);
  assert.equal(c.enfants, 2);
  assert.equal(c.enfantsApres, 0);
  assert.equal(c.velosConsolides, 5);
  assert.equal(c.station, 'ST-COMEDIE');
  const sansEvenement = traceRapport().map((s) => (s.nom === 'parc.consolidation_indice' ? { ...s, evenements: [] } : s));
  assert.equal(decomposerConsolidation(sansEvenement), null);
  assert.equal(decomposerConsolidation(traceEchec('503')), null);
  //  Une lecture après l'événement se compte.
  const tardive = [...traceRapport(), span({ spanId: id(20), parentSpanId: id(7), service: 'parc', tracer: SPRING_DATA, debut: 1300, fin: 1301 })];
  assert.equal(decomposerConsolidation(tardive).enfantsApres, 1);
});

test('decomposerConsolidation : un enfant à cheval sur parc.velos_lus compte, un enfant fini juste avant non', () => {
  const avec = (enfant) => decomposerConsolidation([...traceRapport(), enfant]).enfantsApres;
  //  L'événement est à 1008,3 ms : cet enfant commence avant et finit après.
  assert.equal(avec(span({ spanId: id(21), parentSpanId: id(7), service: 'parc', tracer: SPRING_DATA, debut: 1008, fin: 1009 })), 1);
  assert.equal(avec(span({ spanId: id(22), parentSpanId: id(7), service: 'parc', tracer: SPRING_DATA, debut: 1007, fin: 1008.2 })), 0);
});

test('vueAgentSeul : sans nos spans, la dominante est le SERVER indice-rotation, et ses lectures lui sont rattachées', () => {
  const v = vueAgentSeul(traceRapport());
  assert.equal(v.retires, 1);
  assert.ok(v.spans.every((s) => !s.nom.startsWith('parc.')));
  assert.deepEqual(v.dominantes.map((d) => `${d.genre} ${d.nom}`), ['SERVER GET /stations/{code}/indice-rotation']);
  assert.equal(v.spans.find((s) => s.nom === 'StationJpa.findById').parentSpanId, id(6));
  proche(v.repartition.somme, 520);
  //  Un span manuel dont le parent est hors de la trace (un geste du navigateur) : ses enfants
  //  gardent ce parent externe, et non null.
  const externe = 'f'.repeat(16);
  const sousGeste = traceRapport().map((s) => (s.spanId === id(1) ? { ...s, parentSpanId: id(40) } : s));
  const geste = span({ spanId: id(40), parentSpanId: externe, tracer: 'hai913i.tp3.frontend', service: 'velos-frontend', nom: 'geste.voir_rapport' });
  const vue = vueAgentSeul([geste, ...sousGeste]);
  assert.equal(vue.spans.find((s) => s.spanId === id(1)).parentSpanId, externe);
  assert.equal(vueAgentSeul([...traceRapport()]).spans.find((s) => s.spanId === id(1)).parentSpanId, null);
  //  Les spans d'annotation (@WithSpan) sont retirés aussi.
  assert.ok(!vueAgentSeul(traceEchec('401')).spans.some((s) => s.nom === 'abonne.verification'));
});

test('origineEchec : 503 et 409 du parc, 401 des locations, parc injoignable sur ConnectException', () => {
  const o503 = origineEchec(traceEchec('503'));
  assert.equal(o503.service, 'parc');
  assert.equal(o503.span.nom, 'POST /stations/{code}/retrait');
  assert.match(o503.raison, /station_hors_service/);
  //  Deux feuilles en ERROR : la plus profonde l'emporte, même si l'autre commence plus tôt ;
  //  à profondeur égale, la plus tôt.
  const feuille = (n, parent, debut) => span({ traceId: T2, spanId: id(n), parentSpanId: id(parent), statut: 'ERROR', nom: `f${n}`, debut, fin: debut + 0.1 });
  assert.equal(origineEchec([...traceEchec('503'), feuille(30, 1, 2000.1)]).span.nom, 'POST /stations/{code}/retrait');
  assert.equal(origineEchec([...traceEchec('503'), feuille(31, 5, 2002.6), feuille(32, 5, 2002.55)]).span.nom, 'f32');

  //  409 : le CLIENT est en ERROR, le SERVER du parc UNSET, mais il porte l'événement du refus.
  const o409 = origineEchec(traceEchec('409'));
  assert.equal(o409.service, 'parc');
  assert.equal(o409.span.genre, 'CLIENT');
  assert.match(o409.raison, /parc\.mouvement_refuse.*aucun_velo/);

  const o401 = origineEchec(traceEchec('401'));
  assert.equal(o401.service, 'locations');
  assert.equal(o401.span.nom, 'abonne.verification');

  const panne = origineEchec(traceEchec('connexion'));
  assert.equal(panne.service, 'parc');
  assert.equal(panne.injoignable, true);
  assert.match(panne.raison, /injoignable/);

  assert.equal(origineEchec(traceRapport()), null);
});

test('preuvesEchec : chaque ligne appariée à son span, étape et service déclarés, accord avec la trace', () => {
  const p = preuvesEchec(traceEchec('503'), lignes503());
  assert.equal(p.traceId, T2);
  assert.deepEqual([p.etape, p.motif, p.serviceDeclare, p.origine.service, p.accord],
    ['retrait_parc', 'parc_indisponible', 'parc', 'parc', true]);
  assert.deepEqual(p.lignes.map((l) => `${l.message} -> ${l.span?.nom}`),
    ['location.echec -> location.ouverture', 'parc.mouvement_refuse -> POST /stations/{code}/retrait']);
  assert.ok(p.lignes.every((l) => l.identifiee));
  assert.ok(!JSON.stringify(p).includes('pile'));
  assert.deepEqual(p.enfants.map((e) => `${e.nom} ${e.statut}`), ['abonne.verification UNSET', 'POST ERROR']);
});

test('preuvesEchec : un span_id décalé ne s\'apparie pas, un service déclaré différent est un désaccord', () => {
  const decale = preuvesEchec(traceEchec('503'), lignes503({ spanEchec: id(77) }));
  assert.equal(decale.lignes.find((l) => l.message === 'location.echec').span, null);
  const desaccord = preuvesEchec(traceEchec('503'), lignes503({ enCause: 'locations' }));
  assert.equal(desaccord.serviceDeclare, 'locations');
  assert.equal(desaccord.origine.service, 'parc');
  assert.equal(desaccord.accord, false);
});

test('conclureLenteur : établie sur deux volumes, pas sur un seul, ni à froid, ni si la base pèse', () => {
  const analyse = (options, station) => ({ ...analyserLenteur(traceRapport(options)), station });
  const deux = [analyse({ velos: 5 }, 'ST-COMEDIE'), analyse({ velos: 2 }, 'ST-MOSSON')];
  const c = conclureLenteur(deux);
  assert.equal(c.ok, true);
  assert.ok(c.phrases.some((p) => /502,4 ms/.test(p) && /96,6 %/.test(p)));
  assert.ok(c.phrases.some((p) => /5 vélo\(s\) comme avec 2 vélo\(s\)/.test(p)));
  assert.equal(conclureLenteur([analyse({ velos: 5 }, 'A'), analyse({ velos: 5 }, 'B')]).ok, false);
  assert.equal(conclureLenteur([deux[0]]).ok, false);
  assert.equal(conclureLenteur([analyse({ count: 120 }, 'A'), deux[1]]).ok, false);
  assert.equal(conclureLenteur([{ ...deux[0], partBase: 0.06 }, deux[1]]).ok, false);
});

test('conclureLenteur : le temps après lecture doit être le même à 10 % près pour les deux volumes', () => {
  const analyse = (velos, station, apres) => {
    const a = { ...analyserLenteur(traceRapport({ velos })), station };
    return { ...a, consolidation: { ...a.consolidation, apres } };
  };
  //  499,6 ms contre 440 ms : 11,9 % d'écart, non établi ; contre 460 ms : 7,9 %, établi.
  const loin = conclureLenteur([analyse(5, 'A', 499.6), analyse(2, 'B', 440)]);
  assert.equal(loin.ok, false);
  assert.ok(loin.phrases.some((p) => /écart 11,9 %/.test(p) && /on ne peut pas conclure/.test(p)));
  assert.equal(conclureLenteur([analyse(5, 'A', 499.6), analyse(2, 'B', 460)]).ok, true);
});

test('conclureEchec : établie si statut, lignes, origine et accord sont là ; pas sinon', () => {
  const cas = (statut, preuves, serviceAttendu = 'parc') => ({ libelle: 'ouvrir', attendu: 503, statut, serviceAttendu, preuves });
  const bon = preuvesEchec(traceEchec('503'), lignes503());
  assert.equal(conclureEchec([cas(503, bon)]).ok, true);
  assert.equal(conclureEchec([cas(500, bon)]).ok, false);
  assert.equal(conclureEchec([cas(503, bon, 'locations')]).ok, false);
  assert.equal(conclureEchec([cas(503, preuvesEchec(traceEchec('503'), lignes503({ enCause: 'locations' })))]).ok, false);
  assert.equal(conclureEchec([cas(503, preuvesEchec(traceEchec('503'), lignes503({ spanEchec: id(77) })))]).ok, false);
  assert.equal(conclureEchec([cas(503, preuvesEchec(traceEchec('503'), { locations: [], parc: [] }))]).ok, false);
  assert.equal(conclureEchec([cas(503, null)]).ok, false);
  assert.equal(conclureEchec([]).ok, false);
});

test('codeDeSortie : 2 sans aucune trace, sinon 0 ou 1 selon les conclusions', () => {
  assert.equal(codeDeSortie([{ trace: null }, { trace: null }], 0), 2);
  assert.equal(codeDeSortie([{ trace: traceRapport() }, { trace: null }], 1), 1);
  assert.equal(codeDeSortie([{ trace: traceRapport() }], 0), 0);
});

test('arbre : indentation, temps propre, couche, ERREUR et événements décalés, sans texte d\'exception', () => {
  const lignes = arbre(traceRapport());
  const consolidation = lignes.find((l) => l.includes('parc.consolidation_indice'));
  assert.match(consolidation, /^ {6}parc\.consolidation_indice/);
  assert.match(consolidation, /504,2 ms/);
  assert.match(consolidation, /502,4 ms/);
  assert.match(consolidation, /métier \(span manuel\), parc/);
  assert.ok(lignes.some((l) => /@ \+4,6 ms parc\.velos_lus {2}velos_consolides=5/.test(l)));
  assert.ok(lignes.some((l) => /^ {2}LocationJpa\.findById/.test(l)));
  assert.ok(lignes.some((l) => l.includes('Session.find LocationEntite')));
  const echec = arbre(traceEchec('401'));
  assert.ok(echec.some((l) => l.includes('abonne.verification') && l.endsWith('ERREUR')));
  assert.ok(echec.some((l) => l.includes('@ +0,4 ms exception')));
  assert.ok(!echec.join('\n').includes('texte libre'));
});

test('expurger : la réponse de Jaeger perd exception.message et exception.stacktrace, et se relit', () => {
  const reponse = { result: { resourceSpans: [{
    resource: { attributes: [{ key: 'service.name', value: { stringValue: 'locations' } }] },
    scopeSpans: [{ scope: { name: ANNOTATIONS }, spans: [{
      traceId: T1, spanId: id(1), name: 'abonne.verification', kind: 1, startTimeUnixNano: '1000000', endTimeUnixNano: '2000000',
      attributes: [{ key: 'exception.message', value: { stringValue: 'saisie' } }, { key: 'code.function', value: { stringValue: 'verifier' } }],
      events: [{ name: 'exception', timeUnixNano: '1500000', attributes: [
        { key: 'exception.type', value: { stringValue: 'AbonneRefuse' } },
        { key: 'exception.message', value: { stringValue: 'saisie' } },
        { key: 'exception.stacktrace', value: { stringValue: 'pile' } }] }],
    }] }],
  }] } };
  const propre = expurger(reponse);
  assert.ok(!JSON.stringify(propre).includes('saisie') && !JSON.stringify(propre).includes('pile'));
  assert.ok(JSON.stringify(reponse).includes('saisie'));
  const [s] = aplatir(propre);
  assert.deepEqual(s.attributs, { 'code.function': 'verifier' });
  assert.deepEqual(s.evenements, [{ nom: 'exception', instant: 1.5, attributs: { 'exception.type': 'AbonneRefuse' } }]);
});

test('planDesPas : vélos rendus à leur station de départ, aucun secret dans une URL, le 409 sur option', () => {
  const ctx = { 'ST-COMEDIE': 'L-0006', 'ST-MOSSON': 'L-0007' };
  const { lenteur, echec } = planDesPas();
  const ouvertures = lenteur.filter((p) => p.route === ROUTES.ouvrir).map((p) => p.requete(ctx).corps.codeStation);
  const rendus = lenteur.filter((p) => p.route === ROUTES.rendre).map((p) => p.requete(ctx).corps.codeStation);
  assert.deepEqual(rendus, ouvertures);
  assert.deepEqual(echec.map((p) => [p.attendu, p.serviceAttendu]), [[503, 'parc'], [401, 'locations']]);
  assert.deepEqual(planDesPas(true).echec.map((p) => p.attendu), [503, 401, 409]);
  for (const p of [...lenteur, ...planDesPas(true).echec]) {
    const { chemin } = p.requete(ctx);
    assert.ok(!chemin.includes(SECRET) && !chemin.includes(encodeURIComponent(SECRET)) && !chemin.includes(ADRESSE), chemin);
  }
});
