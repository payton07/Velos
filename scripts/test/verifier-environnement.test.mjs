/**
 * Tests de la lecture et de la comparaison des versions.
 *
 *     node --test 'scripts/test/*.test.mjs'
 *
 * <p>On teste les fonctions pures sur des sorties réelles d'outils, sans
 * lancer les outils eux-mêmes.</p>
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { auMoins, extraireVersion, nodeAccepte } from '../verifier-environnement.mjs';

test('extrait la version de java -version', () => {
  const sortie = 'openjdk version "21.0.5" 2024-10-15 LTS\nOpenJDK Runtime Environment';
  assert.deepEqual(extraireVersion(sortie), [21, 0, 5]);
});

test('extrait la version de mvn -v', () => {
  assert.deepEqual(extraireVersion('Apache Maven 3.9.9 (8e8579a9)'), [3, 9, 9]);
});

test('extrait une version à deux composantes', () => {
  assert.deepEqual(extraireVersion('v2.26'), [2, 26, 0]);
});

test('rend null sans version', () => {
  assert.equal(extraireVersion('commande introuvable'), null);
  assert.equal(extraireVersion(null), null);
});

test('compare les versions composante par composante', () => {
  assert.equal(auMoins([3, 9, 6], [3, 9, 0]), true);
  assert.equal(auMoins([3, 8, 9], [3, 9, 0]), false);
  assert.equal(auMoins([17, 0, 10], [17, 0, 10]), true);
});

test("applique l'exigence d'Angular 21 sur Node", () => {
  assert.equal(nodeAccepte([22, 18, 0]), true);
  assert.equal(nodeAccepte([20, 19, 0]), true);
  assert.equal(nodeAccepte([24, 1, 0]), true);
  assert.equal(nodeAccepte([22, 11, 0]), false);
  assert.equal(nodeAccepte([25, 9, 0]), false);
  assert.equal(nodeAccepte([23, 7, 0]), false);
  assert.equal(nodeAccepte(null), false);
});
