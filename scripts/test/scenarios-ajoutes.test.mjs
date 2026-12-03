/**
 * Tests des scénarios ajoutés (étape C1), sur des spans et des lignes de journal
 * écrits à la main : ni Jaeger ni les services n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CONSOLIDATION, ROUTES, SCENARIOS, codeDeSortie, etatRequis, lignesDeTrace, resumer, traceDuPas,
} from '../scenarios-ajoutes.mjs';
import { ADRESSE, SECRET } from '../requetes-hostiles.mjs';

const T1 = '027b87359c861797b8c7ef71c480e8cc';
const T2 = 'c0a87743fe2f964ae4883409c5e10fee';
const T3 = 'edee7ac6fbe5296b7b0606bd28881874';

/** Un span déjà aplati, comme le rend aplatir(). */
const span = (champs) => ({
  traceId: T1, spanId: 'a', parentSpanId: null, genre: 'INTERNAL', service: 'locations', tracer: 't',
  statut: 'UNSET', message: '', debut: 1000, fin: 1001, attributs: {}, evenements: [], ...champs,
});

/** Une trace de rapport : la racine dure 520 ms, la consolidation `ms`. */
const traceRapport = (traceId, ms, debut = 1000) => [
  span({ traceId, spanId: 's', genre: 'SERVER', nom: ROUTES.rapport, debut, fin: debut + 520 }),
  span({ traceId, spanId: 'c', parentSpanId: 's', genre: 'CLIENT', nom: 'GET', debut: debut + 3, fin: debut + 515 }),
  span({ traceId, spanId: 'p', parentSpanId: 'c', genre: 'SERVER', service: 'parc', nom: 'GET /stations/{code}/indice-rotation', debut: debut + 4, fin: debut + 514 }),
  span({ traceId, spanId: 'k', parentSpanId: 'p', service: 'parc', nom: CONSOLIDATION, debut: debut + 5, fin: debut + 5 + ms, attributs: { 'parc.velos_consolides': 5 } }),
  span({ traceId, spanId: 'n', parentSpanId: 's', nom: 'LocationJpa.countByCodeDepart', debut: debut + 516, fin: debut + 519 }),
];

/** Le refus du parc pendant une restitution (scénario 9, deuxième pas). */
const refusParc = () => [
  span({ traceId: T2, spanId: 's', genre: 'SERVER', nom: ROUTES.rendre, statut: 'ERROR', debut: 2000, fin: 2011 }),
  span({
    traceId: T2, spanId: 'r', parentSpanId: 's', nom: 'location.restitution', statut: 'ERROR', message: 'parc_indisponible',
    attributs: { 'location.etape': 'depot_parc', 'location.service_en_cause': 'parc', 'location.motif': 'parc_indisponible' },
  }),
  span({
    traceId: T2, spanId: 'd', genre: 'SERVER', service: 'parc', nom: 'POST /stations/{code}/depot', statut: 'ERROR',
    evenements: [{ nom: 'parc.mouvement_refuse', attributs: { 'parc.motif': 'station_hors_service' } }],
  }),
];

/** Le refus du service des locations seul (scénario 9, quatrième pas). */
const refusLocations = (avecParc = false) => [
  span({ traceId: T3, spanId: 's', genre: 'SERVER', nom: ROUTES.rendre, statut: 'ERROR', debut: 3000, fin: 3005 }),
  span({
    traceId: T3, spanId: 'r', parentSpanId: 's', nom: 'location.restitution', statut: 'ERROR', message: 'deja_cloturee',
    attributs: { 'location.etape': 'registre', 'location.service_en_cause': 'locations' },
  }),
  ...(avecParc ? [span({ traceId: T3, spanId: 'x', genre: 'SERVER', service: 'parc', nom: 'POST /stations/{code}/depot' })] : []),
];

const echec = (service, motif, niveau = 'WARN', pile = 0) => ({ service, message: 'location.echec', niveau, champs: { 'location.motif': motif }, pile });
const scenario = (n) => SCENARIOS.find((s) => s.numero === n);

test('trois scénarios numérotés 8, 9 et 10, chacun avec un nom, un but et un signal', () => {
  assert.deepEqual(SCENARIOS.map((s) => s.numero), [8, 9, 10]);
  for (const s of SCENARIOS) {
    assert.ok(s.nom.length > 0 && s.but.length > 20, `scénario ${s.numero}`);
    assert.ok(s.signaux.length > 0 && s.signaux.every((x) => ['journal', 'trace'].includes(x)), `scénario ${s.numero}`);
    assert.ok(s.pas.length > 0 && s.pas.every((p) => Object.values(ROUTES).includes(p.route)), `scénario ${s.numero}`);
  }
  assert.equal(scenario(10).mode, 'parc-arrete');
});

test('aucun pas ne met le mot de passe ni l\'adresse dans une URL', () => {
  const ctx = { 'ST-COMEDIE': 'L-0002', 'ST-ARCEAUX': 'L-0003', 'ST-MOSSON': 'L-0004', reference: 'L-0005' };
  for (const s of SCENARIOS) {
    for (const p of s.pas) {
      const { chemin, corps } = p.requete(ctx);
      assert.ok(!chemin.includes(SECRET) && !chemin.includes(encodeURIComponent(SECRET)), chemin);
      assert.ok(!chemin.includes(ADRESSE) && !chemin.includes(encodeURIComponent(ADRESSE)), chemin);
      if (corps?.motDePasse) assert.equal(p.route, ROUTES.ouvrir);
    }
  }
});

test('traceDuPas retient la trace dont le SERVER des locations, de la bonne route, commence dans la fenêtre', () => {
  const spans = [...traceRapport(T1, 507, 1000), ...refusParc()];
  const lot = traceDuPas(spans, { debut: 999.5, fin: 1525, route: ROUTES.rapport });
  assert.equal(lot.length, 5);
  assert.ok(lot.every((s) => s.traceId === T1));
});

test('traceDuPas écarte une autre fenêtre, une autre route, le parc seul, et rend null si plusieurs', () => {
  const spans = [...traceRapport(T1, 507, 1000), ...refusParc()];
  assert.equal(traceDuPas(spans, { debut: 1000.5, fin: 1600, route: ROUTES.rapport }), null);
  assert.equal(traceDuPas(spans, { debut: 900, fin: 1600, route: ROUTES.ouvrir }), null);
  assert.equal(traceDuPas(spans, { debut: 0, fin: 9999, route: 'POST /stations/{code}/depot' }), null);
  const deux = [...traceRapport(T1, 507, 1000), ...traceRapport(T2, 507, 1100)];
  assert.equal(traceDuPas(deux, { debut: 900, fin: 1200, route: ROUTES.rapport }), null);
});

test('resumer : spans, racine, services, ERROR avec description, part de la consolidation', () => {
  const r = resumer(traceRapport(T1, 507));
  assert.equal(r.traceId, T1);
  assert.equal(r.spans, 5);
  assert.equal(r.racine, 520);
  assert.deepEqual(r.services, ['locations', 'parc']);
  assert.deepEqual(r.erreurs, []);
  assert.equal(r.consolidation.ms, 507);
  assert.ok(Math.abs(r.consolidation.part - 507 / 520) < 1e-9);
  assert.equal(r.consolidation.velosConsolides, 5);
  assert.equal(r.countByCodeDepart, 3);

  const e = resumer(refusParc());
  assert.equal(e.erreurs.length, 3);
  assert.deepEqual(e.erreurs[1], { service: 'locations', nom: 'location.restitution', message: 'parc_indisponible' });
  assert.equal(e.consolidation, null);
  assert.ok(e.notables.some((s) => s.evenements.includes('parc.mouvement_refuse')));
});

test('lignesDeTrace : seulement les lignes de ce TraceId, des deux journaux', () => {
  const lignes = {
    locations: [
      { message: 'location.echec', level: 'WARN', trace_id: T2, span_id: 'e1', 'location.motif': 'parc_indisponible', logger_name: 'x' },
      { message: 'location.ouverte', level: 'INFO', trace_id: T1, span_id: 'o1' },
    ],
    parc: [{ message: 'parc.mouvement_refuse', level: 'WARN', trace_id: T2, span_id: 'p1', stack_trace: 'a\nb\nc' }],
  };
  const r = lignesDeTrace(lignes, T2);
  assert.deepEqual(r.map((l) => `${l.service} ${l.message}`), ['locations location.echec', 'parc parc.mouvement_refuse']);
  assert.deepEqual(r[0].champs, { 'location.motif': 'parc_indisponible' });
  assert.equal(r[0].pile, 0);
  assert.equal(r[1].pile, 3);
  assert.deepEqual(lignesDeTrace(lignes, null), []);
});

test('but 8 : visible si la consolidation fait au moins 80 % de chaque rapport', () => {
  const obs = (ms) => [T1, T2, T3].map((id) => ({ route: ROUTES.rapport, trace: resumer(traceRapport(id, ms)) }));
  assert.equal(scenario(8).butVisible(obs(507)), true);
  assert.equal(scenario(8).butVisible(obs(260)), false);
  assert.equal(scenario(8).butVisible(obs(507).slice(0, 2)), false);
});

test('but 9 : visible sur les deux échecs attendus, pas si le 409 traverse le parc ou si une ligne manque', () => {
  const pas = (lotParc, lotLocations, lignesParc) => [
    { trace: null, lignes: [] },
    { trace: resumer(lotParc), lignes: lignesParc },
    { trace: null, lignes: [] },
    { trace: resumer(lotLocations), lignes: [echec('locations', 'deja_cloturee')] },
  ];
  const lignes = [echec('locations', 'parc_indisponible'), { service: 'parc', message: 'parc.mouvement_refuse', niveau: 'WARN', champs: {}, pile: 0 }];
  assert.equal(scenario(9).butVisible(pas(refusParc(), refusLocations(), lignes)), true);
  assert.equal(scenario(9).butVisible(pas(refusParc(), refusLocations(true), lignes)), false);
  assert.equal(scenario(9).butVisible(pas(refusParc(), refusLocations(), lignes.slice(0, 1))), false);
});

test('but 10 : visible si l\'ouverture a sa ligne ERROR et le rapport aucune, pas si le parc a un span', () => {
  const panne = (route, avecParc = false) => resumer([
    span({ spanId: 's', genre: 'SERVER', nom: route, statut: 'ERROR' }),
    span({ spanId: 'c', parentSpanId: 's', genre: 'CLIENT', nom: 'POST', statut: 'ERROR', attributs: { 'error.type': 'java.net.ConnectException' } }),
    ...(avecParc ? [span({ spanId: 'p', genre: 'SERVER', service: 'parc', nom: 'POST /stations/{code}/retrait' })] : []),
  ]);
  const ligne = echec('locations', 'parc_injoignable', 'ERROR', 80);
  assert.equal(scenario(10).butVisible([{ trace: panne(ROUTES.ouvrir), lignes: [ligne] }, { trace: panne(ROUTES.rapport), lignes: [] }]), true);
  assert.equal(scenario(10).butVisible([{ trace: panne(ROUTES.ouvrir, true), lignes: [ligne] }, { trace: panne(ROUTES.rapport), lignes: [] }]), false);
  assert.equal(scenario(10).butVisible([{ trace: panne(ROUTES.ouvrir), lignes: [{ ...ligne, niveau: 'WARN' }] }, { trace: panne(ROUTES.rapport), lignes: [] }]), false);
  assert.equal(scenario(10).butVisible([{ trace: panne(ROUTES.ouvrir), lignes: [ligne] }, { trace: panne(ROUTES.rapport), lignes: [ligne] }]), false);
});

test('etatRequis : refuse --parc-arrete si le parc écoute, et 8 et 9 si un service manque', () => {
  assert.equal(etatRequis('parc-arrete', { parc: false, locations: true }), null);
  assert.match(etatRequis('parc-arrete', { parc: true, locations: true }), /Ctrl-C/);
  assert.match(etatRequis('parc-arrete', { parc: false, locations: false }), /locations/);
  assert.equal(etatRequis('normal', { parc: true, locations: true }), null);
  assert.match(etatRequis('normal', { parc: false, locations: true }), /parc/);
  assert.match(etatRequis('normal', { parc: true, locations: false }), /locations/);
});

test('codeDeSortie : 2 si aucune requête n\'a sa trace, sinon 0 ou 1 selon les scénarios', () => {
  const avec = { trace: resumer(refusParc()) };
  const sans = { trace: null };
  assert.equal(codeDeSortie([sans, sans, sans], 0), 2);
  assert.equal(codeDeSortie([sans, sans, sans], 2), 2);
  assert.equal(codeDeSortie([avec, sans], 1), 1);
  assert.equal(codeDeSortie([avec, avec], 0), 0);
  assert.equal(codeDeSortie([avec, avec], 1), 1);
});

test('scénario 9 : la restitution acceptée et le refus suivant se font à la station de départ', () => {
  const ctx = { reference: 'L-0005' };
  const [ouverture, , rendu, encore] = scenario(9).pas;
  const depart = ouverture.requete(ctx).corps.codeStation;
  assert.equal(rendu.requete(ctx).corps.codeStation, depart);
  assert.equal(encore.requete(ctx).corps.codeStation, depart);
  assert.deepEqual([rendu.attendu, encore.attendu], [200, 409]);
});
