/**
 * Tests des requêtes hostiles : sans service, on vérifie que l'essai prouve
 * quelque chose, c'est-à-dire que chaque requête porte bien une donnée à protéger.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ADRESSE, REQUETES, SECRET, fuites } from '../requetes-hostiles.mjs';

test('chaque requête glisse le mot de passe ou l\'adresse quelque part', () => {
  for (const r of REQUETES) {
    const tout = [r.chemin, r.corps, r.type, r.accept, r.autorisation, r.methode,
      ...Object.values(r.entetes ?? {})].join(' ');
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

test('deux requêtes passent par le rejet de Tomcat, une par service, avec le secret en clair (étape C3)', () => {
  const rejetees = REQUETES.filter((r) => /%2F|%5C/.test(r.chemin));
  assert.deepEqual(rejetees.map((r) => r.service ?? 'locations').sort(), ['locations', 'parc']);
  for (const r of rejetees) {
    assert.equal(r.attendu, 400);
    //  Le secret est écrit tel quel dans le chemin, sans encodeURIComponent : c'est
    //  ce chemin brut que l'agent recopie avant tout filtre.
    assert.ok(r.chemin.includes(SECRET), r.cas);
  }
});

test('User-Agent, Host, X-Forwarded-For et Forwarded portent le secret ou l\'adresse (étape C3)', () => {
  const vus = new Set();
  for (const r of REQUETES.filter((x) => x.entetes)) {
    for (const [nom, valeur] of Object.entries(r.entetes)) {
      assert.ok(fuites(valeur).length > 0, `${r.cas} : ${nom}`);
      vus.add(nom);
    }
    //  Host mal formé : Tomcat refuse en 400 ; les autres passent (200).
    assert.equal(r.attendu, r.entetes.Host ? 400 : 200, r.cas);
  }
  assert.deepEqual([...vus].sort(), ['Forwarded', 'Host', 'User-Agent', 'X-Forwarded-For']);
  assert.ok(REQUETES.some((r) => r.entetes?.Host === SECRET));
  assert.ok(REQUETES.some((r) => r.entetes?.Host === ADRESSE));
});
