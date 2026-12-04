/**
 * Tests des options de l'agent OpenTelemetry (étape B1) et de leur place dans
 * la ligne de commande de la JVM.
 *
 * <p>Aucune JVM n'est lancée : on vérifie seulement les tableaux d'arguments.
 * `argumentsJvm` exige que le jar du service (et, avec l'agent, le fichier de
 * l'agent) existe ; s'il manque, le test est sauté au lieu d'échouer.</p>
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import {
  AGENT, INTERVALLE_METRIQUES_MS, RACINE, SERVICES, argumentsJvm, existe, fichierJournal, optionsAgent,
} from '../lib.mjs';

/** Valeur d'une propriété système `-Dcle=valeur` dans une liste d'options. */
const propriete = (options, cle) => {
  const trouvee = options.filter((o) => o.startsWith(`-D${cle}=`));
  assert.equal(trouvee.length, 1, `une seule option -D${cle}`);
  return trouvee[0].slice(`-D${cle}=`.length);
};

const ENTETE = ['-Dfile.encoding=UTF-8', '-Dsun.stdout.encoding=UTF-8', '-Dsun.stderr.encoding=UTF-8'];

for (const nom of ['parc', 'locations']) {
  test(`optionsAgent('${nom}') : agent à la racine et nom du service`, () => {
    const o = optionsAgent(nom);
    assert.equal(o[0], `-javaagent:${path.join(RACINE, 'opentelemetry-javaagent.jar')}`);
    assert.equal(AGENT, path.join(RACINE, 'opentelemetry-javaagent.jar'));
    assert.equal(propriete(o, 'otel.service.name'), nom);
  });

  test(`optionsAgent('${nom}') : export gRPC vers le Collector sur localhost:4317`, () => {
    const o = optionsAgent(nom);
    assert.equal(propriete(o, 'otel.exporter.otlp.endpoint'), 'http://localhost:4317');
    assert.equal(propriete(o, 'otel.exporter.otlp.protocol'), 'grpc');
  });

  test(`optionsAgent('${nom}') : aucun journal exporté`, () => {
    assert.equal(propriete(optionsAgent(nom), 'otel.logs.exporter'), 'none');
  });

  test(`optionsAgent('${nom}') : motDePasse et courriel masqués dans les URL`, () => {
    const o = optionsAgent(nom);
    const masques = propriete(o, 'otel.instrumentation.sanitization.url.experimental.sensitive-query-parameters')
      .split(',');
    assert.ok(masques.includes('motDePasse'));
    assert.ok(masques.includes('courriel'));
  });

  test(`optionsAgent('${nom}') : ligne de commande, exécutable et machine retirés de la ressource`, () => {
    const cles = propriete(optionsAgent(nom), 'otel.resource.disabled.keys').split(',');
    for (const c of ['process.command_args', 'process.command_line', 'process.executable.path', 'host.name']) {
      assert.ok(cles.includes(c), `${c} doit être retiré`);
    }
  });

  test(`optionsAgent('${nom}') : rien ne vise Jaeger ni le port OTLP/HTTP 4318`, () => {
    const texte = optionsAgent(nom).join(' ');
    for (const port of ['16686', '14250', '14268', '4318']) {
      assert.ok(!texte.includes(port), `aucune option ne doit contenir ${port}`);
    }
    assert.ok(!/jaeger/i.test(texte));
  });
}

test("optionsAgent('parc') : métriques en OTLP toutes les 5 s, sans métriques de la JVM ni exemplaires (D3)", () => {
  const o = optionsAgent('parc');
  assert.equal(SERVICES.parc.metriques, true);
  assert.equal(INTERVALLE_METRIQUES_MS, 5000);
  assert.equal(propriete(o, 'otel.metrics.exporter'), 'otlp');
  assert.equal(propriete(o, 'otel.metric.export.interval'), '5000');
  assert.equal(propriete(o, 'otel.instrumentation.runtime-telemetry.enabled'), 'false');
  assert.equal(propriete(o, 'otel.metrics.exemplar.filter'), 'always_off');
});

test("optionsAgent('locations') : ni métriques ni journaux exportés (D3)", () => {
  const o = optionsAgent('locations');
  assert.equal(SERVICES.locations.metriques, false);
  assert.equal(propriete(o, 'otel.metrics.exporter'), 'none');
  assert.equal(propriete(o, 'otel.logs.exporter'), 'none');
  for (const cle of ['otel.metric.export.interval', 'otel.metrics.exemplar.filter']) {
    assert.ok(!o.some((x) => x.startsWith(`-D${cle}=`)), `${cle} sans objet pour les locations`);
  }
});

/** Saute le test si un des fichiers manque, avec un message qui le nomme. */
async function sauterSiAbsent(t, ...fichiers) {
  for (const f of fichiers) {
    if (!(await existe(f))) {
      t.skip(`${path.relative(RACINE, f)} absent`);
      return true;
    }
  }
  return false;
}

for (const nom of ['parc', 'locations']) {
  test(`argumentsJvm('${nom}') sans agent : exactement la ligne d'avant B1`, async (t) => {
    if (await sauterSiAbsent(t, SERVICES[nom].jar)) return;
    const args = await argumentsJvm(nom, ['-Xmx256m', '-Dserver.port=9999']);
    assert.deepEqual(args, [
      ...ENTETE,
      `-Dlogging.file.name=${fichierJournal(nom)}`,
      '-Xmx256m',
      '-Dserver.port=9999',
      '-jar',
      SERVICES[nom].jar,
    ]);
    assert.ok(!args.some((a) => a.startsWith('-javaagent') || a.startsWith('-Dotel.')));
  });

  test(`argumentsJvm('${nom}') avec agent : options d'agent entre le journal et jvmEnPlus`, async (t) => {
    if (await sauterSiAbsent(t, SERVICES[nom].jar, AGENT)) return;
    const args = await argumentsJvm(nom, ['-Xmx256m'], { agent: true });
    assert.deepEqual(args, [
      ...ENTETE,
      `-Dlogging.file.name=${fichierJournal(nom)}`,
      ...optionsAgent(nom),
      '-Xmx256m',
      '-jar',
      SERVICES[nom].jar,
    ]);
    assert.equal(args.at(-2), '-jar');
  });

  test(`argumentsJvm('${nom}') avec agent : un otel.service.name en plus vient après et l'emporte`, async (t) => {
    if (await sauterSiAbsent(t, SERVICES[nom].jar, AGENT)) return;
    const args = await argumentsJvm(nom, ['-Dotel.service.name=autre'], { agent: true });
    const noms = args.filter((a) => a.startsWith('-Dotel.service.name='));
    //  La JVM retient la dernière valeur d'une même propriété.
    assert.deepEqual(noms, [`-Dotel.service.name=${nom}`, '-Dotel.service.name=autre']);
    assert.ok(args.lastIndexOf('-Dotel.service.name=autre') > args.indexOf(`-Dotel.service.name=${nom}`));
    assert.ok(args.indexOf('-Dotel.service.name=autre') < args.indexOf('-jar'));
  });
}

test('argumentsJvm refuse un service inconnu', async () => {
  await assert.rejects(argumentsJvm('inconnu'), /service inconnu/);
});

test("le message d'agent absent indique la commande de téléchargement (lecture du source)", async () => {
  //  On ne déplace pas le vrai agent : on vérifie le texte du message dans le source.
  const source = await fs.readFile(path.join(RACINE, 'scripts', 'lib.mjs'), 'utf8');
  const debut = source.indexOf('if (agent && !(await existe(AGENT)))');
  assert.notEqual(debut, -1, 'la vérification de l\'agent doit exister dans argumentsJvm');
  const bloc = source.slice(debut);
  //  Le bloc s'arrête à la fin de l'instruction throw.
  const message = bloc.slice(0, bloc.indexOf(');') + 2);
  assert.match(message, /agent OpenTelemetry absent/);
  assert.match(message, /node resources\/telecharger-agent\.mjs/);
});
