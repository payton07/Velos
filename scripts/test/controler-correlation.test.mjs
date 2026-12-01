/**
 * Tests du contrôle de la corrélation entre journal et trace (point de contrôle B4),
 * sur des lignes de journal et des spans écrits à la main : ni Jaeger ni les
 * services n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { apparier, controlerB4, dernierGesteRendre, paireAMontrer, spanAttendu } from '../controler-correlation.mjs';

const T1 = 'd1634d34806afd0de77aca2e97f58478';
const T2 = '7ae623e19a2eced32638f77302482a13';

/** Un span déjà aplati, comme le rend aplatir(). */
const span = (champs) => ({
  traceId: T1, parentSpanId: null, genre: 'INTERNAL', service: 'locations', debut: 0,
  attributs: {}, evenements: [], ...champs,
});

const SERVER = span({ spanId: 'bafb696bb7adda83', nom: 'POST /locations/{reference}/restitution', genre: 'SERVER' });
const RESTITUTION = span({
  spanId: 'fe06dd3be39df7c8', parentSpanId: SERVER.spanId, nom: 'location.restitution',
  attributs: { 'location.reference': 'L-0001', 'location.duree_minutes': '1', 'location.montant': 1.05 },
});
const OUVERTURE = span({
  spanId: 'ff50742f290198f1', nom: 'location.ouverture',
  attributs: { 'location.station': 'ST-GARE', 'location.motif': 'mouvement_refuse' },
});
const RETRAIT = span({
  traceId: T2, spanId: 'cce391e48a890b31', nom: 'POST /stations/{code}/retrait', genre: 'SERVER', service: 'parc',
  evenements: [{ nom: 'parc.mouvement_refuse', attributs: { 'parc.station': 'ST-GARE', 'parc.motif': 'aucun_velo' } }],
});
const SPANS = [SERVER, RESTITUTION, OUVERTURE, RETRAIT];

const CLOTUREE = {
  message: 'location.cloturee', trace_id: T1, span_id: RESTITUTION.spanId,
  'location.reference': 'L-0001', 'location.duree_minutes': 1, 'location.montant': 1.05,
};
const ECHEC = {
  message: 'location.echec', trace_id: T1, span_id: OUVERTURE.spanId,
  'location.operation': 'ouverture', 'location.motif': 'mouvement_refuse',
};
const REFUS = {
  message: 'parc.mouvement_refuse', trace_id: T2, span_id: RETRAIT.spanId,
  'parc.station': 'ST-GARE', 'parc.motif': 'aucun_velo',
};

const echecs = (lignes, spans = SPANS) => controlerB4(apparier(lignes, spans)).filter((r) => !r.ok).map((r) => r.libelle);

test('spanAttendu : le span de chacun des quatre événements du métier', () => {
  assert.deepEqual(spanAttendu({ message: 'location.ouverte' }), { nom: 'location.ouverture' });
  assert.deepEqual(spanAttendu({ message: 'location.cloturee' }), { nom: 'location.restitution' });
  assert.deepEqual(spanAttendu({ message: 'location.echec', 'location.operation': 'restitution' }),
    { nom: 'location.restitution' });
  assert.deepEqual(spanAttendu({ message: 'parc.mouvement_refuse' }),
    { genre: 'SERVER', evenement: 'parc.mouvement_refuse' });
  assert.equal(spanAttendu({ message: 'Started Application' }), null);
});

test('des lignes et des spans conformes passent les quatre contrôles', () => {
  const r = controlerB4(apparier([CLOTUREE, ECHEC, REFUS], SPANS));
  assert.equal(r.length, 4);
  assert.deepEqual(r.filter((x) => !x.ok), []);
});

test('une ligne sans trace_id (service lancé sans agent) fait échouer le premier contrôle', () => {
  const { trace_id: _t, span_id: _s, ...sansAgent } = CLOTUREE;
  assert.deepEqual(echecs([sansAgent, REFUS]), ['chaque ligne du métier porte trace_id et span_id']);
  //  Aucune ligne du tout n'est pas une réussite.
  assert.ok(echecs([]).includes('chaque ligne du métier porte trace_id et span_id'));
});

test('sans aucun identifiant (services sans agent), seul le premier contrôle est rendu, en échec', () => {
  const { trace_id: _t, span_id: _s, ...sansAgent } = CLOTUREE;
  const r = controlerB4(apparier([sansAgent], SPANS));
  assert.deepEqual(r.map((x) => [x.libelle, x.ok]), [['chaque ligne du métier porte trace_id et span_id', false]]);
});

test('paireAMontrer : jamais une ligne sans identifiant', () => {
  const { trace_id: _t, span_id: _s, ...sansAgent } = CLOTUREE;
  assert.equal(paireAMontrer(apparier([sansAgent], SPANS)), null);
  assert.equal(paireAMontrer(apparier([CLOTUREE, sansAgent], SPANS)).ligne, CLOTUREE);
});

test('une ligne écrite hors de la portée de son span manuel porte le SpanId du parent', () => {
  const horsPortee = { ...CLOTUREE, span_id: SERVER.spanId };
  assert.deepEqual(echecs([horsPortee]), ['chaque ligne est écrite dans le span attendu']);
});

test('un span absent de Jaeger fait échouer le deuxième contrôle', () => {
  assert.deepEqual(echecs([CLOTUREE, REFUS], [SERVER, RESTITUTION]),
    ['chaque ligne retrouve son span dans Jaeger (même TraceId et SpanId)']);
});

test('un montant qui diffère entre la ligne et le span est signalé', () => {
  const r = controlerB4(apparier([{ ...CLOTUREE, 'location.montant': 2.1 }], SPANS));
  const ko = r.filter((x) => !x.ok);
  assert.deepEqual(ko.map((x) => x.libelle), ['ligne et span portent les mêmes valeurs du métier']);
  assert.match(ko[0].obtenu, /location\.montant/);
});

test('parc.mouvement_refuse sur un SERVER sans l événement fait échouer le troisième contrôle', () => {
  const sansEvenement = { ...RETRAIT, evenements: [] };
  assert.deepEqual(echecs([REFUS], [sansEvenement]), ['chaque ligne est écrite dans le span attendu']);
});

test('dernierGesteRendre : la racine geste.rendre la plus récente du navigateur', () => {
  const geste = (traceId, debut, parentSpanId = null) =>
    span({ traceId, spanId: '813b076c46a68a29', nom: 'geste.rendre', service: 'velos-frontend', debut, parentSpanId });
  const recent = geste(T2, 20);
  assert.equal(dernierGesteRendre([geste(T1, 10), recent, geste(T1, 30, 'aaaaaaaaaaaaaaaa')]), recent);
  assert.equal(dernierGesteRendre([SERVER]), null);
});
