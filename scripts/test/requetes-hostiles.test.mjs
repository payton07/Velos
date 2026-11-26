/**
 * Tests des requêtes hostiles : sans service, on vérifie que l'essai prouve
 * quelque chose, c'est-à-dire que chaque requête porte bien une donnée à protéger.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ADRESSE, REQUETES, SECRET, fuites } from '../requetes-hostiles.mjs';

test('chaque requête glisse le mot de passe ou l\'adresse quelque part', () => {
  for (const r of REQUETES) {
    const tout = [r.chemin, r.corps, r.type, r.accept, r.autorisation, r.methode].join(' ');
    assert.ok(fuites(decodeURIComponent(tout)).length > 0, `requête sans donnée à protéger : ${r.cas}`);
  }
});

test('la détection reconnaît le secret, un fragment, l\'adresse et le nom de champ', () => {
  assert.ok(fuites(`rejected value [${SECRET}]`).length > 0);
  assert.ok(fuites(SECRET.slice(0, 8)).length > 0);
  assert.ok(fuites(`courriel=${ADRESSE}`).length > 0);
  assert.ok(fuites('field motDePasse').length > 0);
  assert.ok(fuites("Unrecognized token 'Zx9VoleTandem'").length > 0);
  assert.deepEqual(fuites('{"detail":"requête invalide : courriel"}'), []);
  assert.deepEqual(fuites('{"message":"parc.mouvement_refuse","parc.station":"inconnue"}'), []);
});
