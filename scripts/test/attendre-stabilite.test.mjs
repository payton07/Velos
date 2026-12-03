/**
 * Tests de attendreStabilite (lib.mjs), la relecture de Jaeger jusqu'à un résultat
 * stable, sans Jaeger : la lecture et l'attente sont des fonctions injectées.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { attendreStabilite } from '../lib.mjs';

/** Une source qui rend successivement des listes de ces tailles, puis la dernière. */
function source(tailles) {
  let lectures = 0;
  const lire = async () => {
    const n = tailles[Math.min(lectures, tailles.length - 1)];
    lectures += 1;
    return Array.from({ length: n }, (_, i) => i);
  };
  return { lire, lectures: () => lectures };
}

/** Une attente qui ne dort pas, et qui compte ses appels et leur durée demandée. */
function sansAttente() {
  const appels = [];
  return { attendre: async (ms) => { appels.push(ms); }, appels };
}

test('attendreStabilite : relit tant que le nombre change, et s\'arrête à deux lectures égales', async () => {
  const s = source([4, 7, 9, 9, 12]);
  const a = sansAttente();
  const resultat = await attendreStabilite(s.lire, { attendre: a.attendre });
  assert.equal(resultat.length, 9);
  assert.equal(s.lectures(), 4);
  assert.deepEqual(a.appels, [500, 500, 500, 500]);
});

test('attendreStabilite : attend aussi que le résultat soit prêt, même stable', async () => {
  const s = source([3, 3, 3, 3, 5, 5]);
  const resultat = await attendreStabilite(s.lire, { attendre: sansAttente().attendre, pret: (r) => r.length >= 5 });
  assert.equal(resultat.length, 5);
  assert.equal(s.lectures(), 6);
});

test('attendreStabilite : abandonne après le nombre d\'essais, avec la dernière lecture', async () => {
  const s = source([1, 2, 3, 4, 5, 6, 7, 8]);
  const resultat = await attendreStabilite(s.lire, { attendre: sansAttente().attendre, essais: 5 });
  assert.equal(resultat.length, 5);
  assert.equal(s.lectures(), 5);
});

test('attendreStabilite : une erreur de lecture remonte à l\'appelant', async () => {
  const lire = async () => { throw new Error('Jaeger injoignable'); };
  await assert.rejects(attendreStabilite(lire, { attendre: sansAttente().attendre }), /injoignable/);
});
