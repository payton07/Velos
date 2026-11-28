/**
 * Tests de la chaîne d'observabilité (étapes B1 et B3) : observabilite/docker-compose.yml
 * et observabilite/otel-collector-config.yaml.
 *
 * <p>On lit les deux fichiers comme du texte, sans bibliothèque YAML : les
 * commentaires sont retirés, puis on descend dans les clés par l'indentation.
 * Cela suffit pour ces deux fichiers, écrits en YAML par blocs.</p>
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { RACINE } from '../lib.mjs';

const DOSSIER = path.join(RACINE, 'observabilite');

/** Lignes utiles d'un fichier YAML : commentaires et lignes vides retirés. */
async function lignesUtiles(fichier) {
  const texte = await fs.readFile(path.join(DOSSIER, fichier), 'utf8');
  return texte
    .split(/\r?\n/)
    .map((l) => l.replace(/(^|\s)#.*$/, '').replace(/\s+$/, ''))
    .filter((l) => l.trim() !== '');
}

const indentation = (l) => l.length - l.trimStart().length;

/**
 * Le contenu d'une clé (les lignes plus indentées qui la suivent), en
 * descendant le chemin donné. Rend null si une clé du chemin manque.
 */
function bloc(lignes, ...chemin) {
  let courant = lignes;
  for (const cle of chemin) {
    const i = courant.findIndex((l) => l.trim() === `${cle}:` || l.trim().startsWith(`${cle}: `));
    if (i === -1) return null;
    const niveau = indentation(courant[i]);
    const fin = courant.findIndex((l, j) => j > i && indentation(l) <= niveau);
    courant = courant.slice(i, fin === -1 ? undefined : fin);
    //  La première ligne est la clé elle-même ; on la garde pour lire une valeur en ligne.
  }
  return courant;
}

/** Valeur écrite sur la ligne de la clé : `cle: valeur`. */
const valeurEnLigne = (blocCle) => blocCle?.[0].trim().replace(/^[^:]+:\s*/, '').replace(/^"|"$/g, '') ?? null;

/** Éléments d'une liste, en ligne `[a, b]` ou en tirets. */
function liste(blocCle) {
  if (!blocCle) return [];
  const enLigne = valeurEnLigne(blocCle);
  if (enLigne && enLigne.startsWith('[')) {
    return enLigne.slice(1, -1).split(',').map((x) => x.trim()).filter(Boolean);
  }
  return blocCle.slice(1)
    .filter((l) => l.trim().startsWith('- '))
    .map((l) => l.trim().slice(2).trim().replace(/^["']|["']$/g, ''));
}

/** Clés directes d'un bloc (celles du premier niveau sous la clé). */
function sousCles(blocCle) {
  if (!blocCle || blocCle.length < 2) return [];
  const niveau = indentation(blocCle[1]);
  return blocCle.slice(1)
    .filter((l) => indentation(l) === niveau && /^\s*[\w./-]+:/.test(l))
    .map((l) => l.trim().replace(/:.*$/, ''));
}

const COMPOSE = await lignesUtiles('docker-compose.yml');
const COLLECTOR = await lignesUtiles('otel-collector-config.yaml');

test('compose : deux services, le Collector et Jaeger', () => {
  assert.deepEqual(sousCles(bloc(COMPOSE, 'services')).sort(), ['collector', 'jaeger']);
});

test('compose : images épinglées aux versions du sujet, jamais latest', () => {
  const images = COMPOSE.filter((l) => /^\s*image:/.test(l)).map((l) => l.trim().slice('image:'.length).trim());
  assert.equal(images.length, 2);
  for (const image of images) {
    assert.match(image, /:\d+\.\d+\.\d+$/, `${image} doit porter une version x.y.z`);
    assert.ok(!/latest/.test(image));
  }
  assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', 'collector', 'image')), 'otel/opentelemetry-collector:0.162.0');
  assert.equal(valeurEnLigne(bloc(COMPOSE, 'services', 'jaeger', 'image')), 'jaegertracing/jaeger:2.22.0');
});

test('compose : le Collector publie 4317 (JVM) et 4318 (navigateur), Jaeger seulement 16686', () => {
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'collector', 'ports')), ['4317:4317', '4318:4318']);
  assert.deepEqual(liste(bloc(COMPOSE, 'services', 'jaeger', 'ports')), ['16686:16686']);
});

test("compose : aucun port OTLP de Jaeger n'est publié sur l'hôte", () => {
  const publies = liste(bloc(COMPOSE, 'services', 'jaeger', 'ports')).join(' ');
  for (const port of ['4317', '4318', '14250', '14268']) {
    assert.ok(!publies.includes(port), `Jaeger ne doit pas publier ${port}`);
  }
});

test('Collector : récepteur otlp en gRPC sur 4317', () => {
  const grpc = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'grpc');
  assert.ok(grpc, 'receivers.otlp.protocols.grpc doit exister');
  assert.equal(valeurEnLigne(bloc(grpc, 'endpoint')), '0.0.0.0:4317');
});

test('Collector : deux protocoles, gRPC pour les JVM et HTTP pour le navigateur', () => {
  assert.deepEqual(sousCles(bloc(COLLECTOR, 'receivers', 'otlp', 'protocols')).sort(), ['grpc', 'http']);
});

test('Collector : récepteur otlp en HTTP sur 4318', () => {
  const http = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'http');
  assert.ok(http, 'receivers.otlp.protocols.http doit exister');
  assert.equal(valeurEnLigne(bloc(http, 'endpoint')), '0.0.0.0:4318');
});

test("Collector : le CORS du récepteur HTTP n'admet que l'origine du frontal, jamais *", () => {
  const cors = bloc(COLLECTOR, 'receivers', 'otlp', 'protocols', 'http', 'cors');
  assert.ok(cors, 'receivers.otlp.protocols.http.cors doit exister');
  const origines = liste(bloc(cors, 'allowed_origins'));
  assert.deepEqual(origines, ['http://localhost:4200']);
  assert.ok(!cors.join('\n').includes('*'));
});

test('Collector : le pipeline traces va de otlp à Jaeger en passant par batch', () => {
  const traces = bloc(COLLECTOR, 'service', 'pipelines', 'traces');
  assert.deepEqual(liste(bloc(traces, 'receivers')), ['otlp']);
  assert.ok(liste(bloc(traces, 'processors')).includes('batch'));
  assert.ok(liste(bloc(traces, 'exporters')).includes('otlp_grpc/jaeger'));
  //  Chaque composant cité par le pipeline doit être déclaré.
  assert.ok(sousCles(bloc(COLLECTOR, 'processors')).includes('batch'));
  for (const e of liste(bloc(traces, 'exporters'))) {
    assert.ok(sousCles(bloc(COLLECTOR, 'exporters')).includes(e), `exportateur ${e} déclaré`);
  }
});

test("Collector : l'export vers Jaeger passe par le réseau interne, jamais par localhost", () => {
  assert.equal(valeurEnLigne(bloc(COLLECTOR, 'exporters', 'otlp_grpc/jaeger', 'endpoint')), 'jaeger:4317');
  const exportateurs = bloc(COLLECTOR, 'exporters').join('\n');
  assert.ok(!/localhost|127\.0\.0\.1/.test(exportateurs));
});
