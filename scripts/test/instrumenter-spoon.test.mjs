/**
 * Tests des fonctions pures de instrumenter-spoon.mjs (bonus D1), sur des sorties de
 * Maven et des diffs écrits à la main : ni Maven ni Java n'ont besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  TESTS_ATTENDUS, analyserDiff, annoteesDuRapport, annoteesVerifiees, chemins, codeDeSortie, lireTestsRun, projetsDe, verifierProjet,
} from '../instrumenter-spoon.mjs';

const DIFF_PARC = `diff --git a/parc/src/main/java/hai913i/tp3/parc/service/ServiceParc.java b/target/spoon/parc/src/main/java/hai913i/tp3/parc/service/ServiceParc.java
index 5aba1ed..d8bdc0b 100644
--- a/parc/src/main/java/hai913i/tp3/parc/service/ServiceParc.java
+++ b/target/spoon/parc/src/main/java/hai913i/tp3/parc/service/ServiceParc.java
@@ -22,0 +23 @@ import io.opentelemetry.context.Scope;
+import io.opentelemetry.instrumentation.annotations.WithSpan;
@@ -123,0 +125 @@ public class ServiceParc {
+    @WithSpan("parc.stations")
@@ -131,0 +134 @@ public class ServiceParc {
+    @WithSpan("parc.disponibles")
`;

const MAVEN = `[INFO] Tests run: 9, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 1.2 s -- in hai913i.tp3.parc.service.ServiceParcTest
[INFO] Results:
[INFO]
[INFO] Tests run: 44, Failures: 0, Errors: 0, Skipped: 0
[INFO] BUILD SUCCESS`;

test('projetsDe : tous, un service, ou une erreur', () => {
  assert.deepEqual(projetsDe(), ['parc', 'locations']);
  assert.deepEqual(projetsDe('tous'), ['parc', 'locations']);
  assert.deepEqual(projetsDe('locations'), ['locations']);
  assert.throws(() => projetsDe('frontend'), /argument inconnu/);
});

test('chemins : la copie sous target/spoon, les preuves sous preuves/spoon, jamais dans le service', () => {
  const c = chemins('parc');
  assert.match(c.copie.split('\\').join('/'), /\/target\/spoon\/parc$/);
  assert.match(c.diff.split('\\').join('/'), /\/preuves\/spoon\/parc\.diff$/);
  assert.match(c.preuveNaif.split('\\').join('/'), /\/preuves\/spoon\/parc-naif\.txt$/);
  for (const p of Object.values(c)) assert.doesNotMatch(p.split('\\').join('/'), /\/(parc|locations)\/src\//);
});

test('lireTestsRun : la ligne du bloc Results, pas celle d\'une classe', () => {
  assert.deepEqual(lireTestsRun(MAVEN), { run: 44, failures: 0, errors: 0, skipped: 0 });
  assert.equal(lireTestsRun('[ERROR] COMPILATION ERROR'), null);
  assert.deepEqual(lireTestsRun('[ERROR] Tests run: 76, Failures: 2, Errors: 1, Skipped: 0'),
    { run: 76, failures: 2, errors: 1, skipped: 0 });
});

const VERIFICATION = `ANNOTEE ServiceParc#disponibles(String) @WithSpan("parc.disponibles"), retirée du modèle de la copie
ANNOTEE ServiceParc#stations() @WithSpan("parc.stations"), retirée du modèle de la copie
modèle  24 unité(s) imprimée(s) des deux côtés, 24 identique(s) après retrait des annotations de la règle
OK : la copie ne diffère de l'original que par les annotations de la règle.`;

test('analyserDiff : compte les lignes et relève les annotations ajoutées', () => {
  const d = analyserDiff(DIFF_PARC);
  assert.equal(d.fichiers, 1);
  assert.equal(d.ajouts, 3);
  assert.equal(d.retraits, 0);
  assert.deepEqual(d.annotations, ['parc.stations', 'parc.disponibles']);
  assert.equal(analyserDiff(`${DIFF_PARC}-    public Velo retirer(String code) {\n`).retraits, 1);
});

test('annoteesVerifiees : les noms retirés par la vérification', () => {
  assert.deepEqual(annoteesVerifiees(VERIFICATION), ['parc.disponibles', 'parc.stations']);
  assert.deepEqual(annoteesVerifiees('ECART   ServiceParc#stations() : absent'), []);
});

test('verifierProjet : conforme, puis chaque écart', () => {
  const tests = { run: TESTS_ATTENDUS.parc, failures: 0, errors: 0, skipped: 0 };
  const ok = { projet: 'parc', tests, verification: { code: 0, sortie: VERIFICATION },
    annoteesRapport: ['parc.stations', 'parc.disponibles'], annoteesVerifiees: annoteesVerifiees(VERIFICATION) };
  assert.deepEqual(verifierProjet(ok), []);
  assert.equal(verifierProjet({ ...ok, tests: { ...tests, run: 43 } }).length, 1);
  assert.equal(verifierProjet({ ...ok, tests: { ...tests, failures: 1 } }).length, 1);
  assert.match(verifierProjet({ ...ok, tests: null })[0], /ne se construit pas/);
  const ecart = 'ECART   src/main/java/X.java : ligne 3 imprimée, original [a], copie [b]';
  assert.match(verifierProjet({ ...ok, verification: { code: 1, sortie: ecart } })[0], /modèle a rendu 1 : ECART/);
  assert.match(verifierProjet({ ...ok, annoteesRapport: ['parc.stations'] })[0], /différentes/);
});

test('annoteesDuRapport : les noms de span des seules méthodes annotées', () => {
  const json = JSON.stringify({ decisions: [
    { classe: 'ServiceParc', signature: 'stations()', decision: 'annotee', nomSpan: 'parc.stations' },
    { classe: 'ServiceParc', signature: 'station(String)', decision: 'ecartee', nomSpan: null },
  ] });
  assert.deepEqual(annoteesDuRapport(json), ['parc.stations']);
});

test('codeDeSortie : 2 pour l\'environnement, 1 pour un échec ou une fuite, 0 sinon', () => {
  assert.equal(codeDeSortie({ environnement: true }), 2);
  assert.equal(codeDeSortie({ echecs: 1 }), 1);
  assert.equal(codeDeSortie({ fuite: true }), 1);
  assert.equal(codeDeSortie({}), 0);
});
