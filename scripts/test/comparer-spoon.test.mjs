/**
 * Tests des fonctions pures de comparer-spoon.mjs (bonus D1), sur des spans écrits à la
 * main dans la forme que rend aplatir() : ni Jaeger ni les services n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import {
  PREFIXE_SPOON, REQUETES_SPOON, codeDeSortie, comparerTraces, compterParNom, ecartsDe, etatAvantDemarrage,
  formaterRequete, jarDe, nouveauTraceparent, spanDEntree,
} from '../comparer-spoon.mjs';
import { SECRET, ADRESSE, fuites } from '../requetes-hostiles.mjs';

const span = (spanId, nom, parentSpanId, debut, fin, extra = {}) => ({
  traceId: 't', spanId, parentSpanId, nom, genre: 'INTERNAL', debut, fin, attributs: {}, evenements: [], ...extra,
});
const serveur = (spanId, nom, parent, debut, fin, extra = {}) => span(spanId, nom, parent, debut, fin, { genre: 'SERVER', ...extra });

/** GET /stations du parc, avant : le SERVER et ses requêtes SQL. */
const AVANT = [
  serveur('s', 'GET /stations', 'dehors', 0, 20),
  span('q1', 'SELECT station', 's', 1, 2),
  ...[1, 2, 3, 4, 5, 6].map((k) => span(`c${k}`, 'SELECT velo', 's', 2 + k, 3 + k)),
];
/** Après : les mêmes, plus parc.stations et six parc.disponibles. */
const APRES = [
  serveur('s', 'GET /stations', 'dehors', 0, 24),
  span('w', 'parc.stations', 's', 1, 3, { attributs: { 'code.function.name': 'stations' } }),
  span('q1', 'SELECT station', 'w', 1, 2),
  ...[1, 2, 3, 4, 5, 6].map((k) => span(`d${k}`, 'parc.disponibles', 's', 2 + k, 3.5 + k)),
  ...[1, 2, 3, 4, 5, 6].map((k) => span(`c${k}`, 'SELECT velo', `d${k}`, 2 + k, 3 + k)),
];

const PARC_STATIONS = REQUETES_SPOON.find((r) => r.service === 'parc' && r.chemin === '/stations');
const RETRAIT = REQUETES_SPOON.find((r) => r.evenement);

test('nouveauTraceparent : le préfixe d1d1d1d1 et un parent jamais nul', () => {
  const { traceId, traceparent } = nouveauTraceparent(Buffer.alloc(20));
  assert.equal(traceId, `${PREFIXE_SPOON}${'0'.repeat(24)}`);
  assert.equal(traceparent, `00-${traceId}-0000000000000001-01`);
  assert.match(nouveauTraceparent().traceparent, /^00-d1d1d1d1[0-9a-f]{24}-[0-9a-f]{16}-01$/);
  assert.throws(() => nouveauTraceparent(Buffer.alloc(3)));
});

test('les requêtes ne portent ni le mot de passe ni l\'adresse du jeu d\'essai', () => {
  const texte = JSON.stringify(REQUETES_SPOON);
  assert.equal(texte.includes(SECRET), false);
  assert.equal(texte.includes(ADRESSE), false);
  assert.deepEqual(fuites(REQUETES_SPOON.map((r) => `${r.cas} ${r.chemin}`).join('\n')), []);
});

test('jarDe : le jar d\'origine avant, celui de la copie transformée après', () => {
  assert.match(jarDe('parc', 'avant').split(path.sep).join('/'), /\/parc\/target\/parc\.jar$/);
  assert.match(jarDe('locations', 'apres').split(path.sep).join('/'), /\/target\/spoon\/locations\/target\/locations\.jar$/);
});

test('compterParNom et spanDEntree', () => {
  assert.equal(compterParNom(APRES)['parc.disponibles'], 6);
  assert.equal(spanDEntree(APRES).spanId, 's');
  assert.equal(spanDEntree([]), null);
});

test('comparerTraces : les spans ajoutés, leurs durées, leurs attributs', () => {
  const c = comparerTraces(AVANT, APRES, PARC_STATIONS);
  assert.equal(c.spansAvant, 8);
  assert.equal(c.spansApres, 15);
  assert.deepEqual(c.ajoutes, { 'parc.stations': 1, 'parc.disponibles': 6 });
  assert.deepEqual(c.retires, {});
  assert.equal(c.dureeAvant, 20);
  assert.equal(c.dureeApres, 24);
  assert.deepEqual(c.dureesAjoutes['parc.disponibles'], { total: 9, moyenne: 1.5 });
  assert.deepEqual(c.attributsAjoutes, ['code.function.name']);
  assert.equal(c.exceptions, 0);
  assert.deepEqual(ecartsDe(PARC_STATIONS, { avant: 200, apres: 200 }, c), []);
});

test('ecartsDe : statut changé, span disparu, ajout inattendu, exception, événement déplacé', () => {
  const c = comparerTraces(AVANT, APRES, PARC_STATIONS);
  assert.equal(ecartsDe(PARC_STATIONS, { avant: 200, apres: 500 }, c).length, 1);
  assert.match(ecartsDe(PARC_STATIONS, { avant: 200, apres: 200 }, comparerTraces(APRES, AVANT))[0], /disparu/);
  const exception = APRES.map((s) => (s.spanId === 'w'
    ? { ...s, evenements: [{ nom: 'exception', attributs: {} }] } : s));
  assert.match(ecartsDe(PARC_STATIONS, { avant: 200, apres: 200 }, comparerTraces(AVANT, exception)).join(), /exception/);

  //  Le retrait refusé : l'événement doit rester sur le SERVER, et rien n'est ajouté.
  const refus = { evenements: [{ nom: 'parc.mouvement_refuse', attributs: {} }] };
  const avantRetrait = [serveur('r', 'POST /stations/{code}/retrait', 'dehors', 0, 5, refus)];
  assert.deepEqual(ecartsDe(RETRAIT, { avant: 404, apres: 404 }, comparerTraces(avantRetrait, avantRetrait, RETRAIT)), []);
  const deplace = [serveur('r', 'POST /stations/{code}/retrait', 'dehors', 0, 5),
    span('x', 'parc.retirer', 'r', 1, 4, refus)];
  const e = ecartsDe(RETRAIT, { avant: 404, apres: 404 }, comparerTraces(avantRetrait, deplace, RETRAIT));
  assert.equal(e.length, 2);
  assert.match(e.join(), /parc\.mouvement_refuse n'est plus sur le span SERVER/);
});

test('formaterRequete et codeDeSortie', () => {
  const comparaison = comparerTraces(AVANT, APRES, PARC_STATIONS);
  const j = { requete: PARC_STATIONS, statuts: { avant: 200, apres: 200 }, comparaison,
    traceIds: { avant: 'a', apres: 'b' }, ecarts: [] };
  const lignes = formaterRequete(PARC_STATIONS, j).join('\n');
  assert.match(lignes, /spans {9}avant 8 {3}après 15 {3}\(\+7\)/);
  assert.match(lignes, /parc\.disponibles x6/);
  assert.equal(codeDeSortie([j]), 0);
  assert.equal(codeDeSortie([j], true), 1);
  assert.equal(codeDeSortie([{ ...j, ecarts: ['x'] }]), 1);
  assert.equal(codeDeSortie([{ ...j, comparaison: { ...comparaison, spansApres: 0 } }]), 2);
  assert.equal(codeDeSortie([]), 2);
});

test('etatAvantDemarrage : ports pris, chaîne absente, jars ou agent manquants', () => {
  const ok = { ports: { 8080: false, 8081: false }, jaeger: true, collector: true, jars: { a: true }, agent: true };
  assert.equal(etatAvantDemarrage(ok), null);
  assert.match(etatAvantDemarrage({ ...ok, ports: { 8080: true, 8081: false } }), /8080/);
  assert.match(etatAvantDemarrage({ ...ok, collector: false }), /4317/);
  assert.match(etatAvantDemarrage({ ...ok, jaeger: false }), /Jaeger/);
  assert.match(etatAvantDemarrage({ ...ok, jars: { 'target/spoon/parc/target/parc.jar': false } }), /instrumenter-spoon/);
  assert.match(etatAvantDemarrage({ ...ok, agent: false }), /agent/);
});
