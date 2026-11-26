/**
 * Tests du contrôle des journaux, sur des lignes écrites à la main au format
 * logstash : aucun service n'a besoin de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { controler, lireLignes } from '../controler-journaux.mjs';

const ligne = (objet) => JSON.stringify({ '@timestamp': '2026-11-26T00:00:00+01:00', ...objet });

const LOCATIONS_CONFORMES = [
  ligne({ message: 'location.ouverte', level: 'INFO', 'location.reference': 'L-0001', 'location.station_depart': 'ST-COMEDIE' }),
  ligne({ message: 'location.echec', level: 'WARN', 'location.motif': 'mouvement_refuse' }),
  ligne({ message: 'location.echec', level: 'WARN', 'location.motif': 'parc_indisponible' }),
  ligne({ message: 'location.echec', level: 'WARN', 'location.motif': 'abonne_refuse' }),
  ligne({ message: 'location.cloturee', level: 'INFO', 'location.duree_minutes': 1, 'location.montant': 1.05, 'location.station_arrivee': 'ST-ARCEAUX' }),
].join('\n') + '\n';

const PARC_CONFORME = [
  ligne({ message: 'parc.mouvement_refuse', level: 'WARN', 'parc.motif': 'aucun_velo' }),
  ligne({ message: 'parc.mouvement_refuse', level: 'WARN', 'parc.motif': 'station_hors_service' }),
].join('\n') + '\n';

const echecs = (r) => r.filter((x) => !x.ok).map((x) => x.libelle);

test('des journaux conformes passent tous les contrôles', () => {
  const r = controler(lireLignes(LOCATIONS_CONFORMES), lireLignes(PARC_CONFORME));
  assert.deepEqual(echecs(r), []);
});

test('une ligne illisible est signalée avec son numéro', () => {
  const { illisibles } = lireLignes('{"a":1}\npas du json\n{"b":2}\n');
  assert.deepEqual(illisibles, [2]);
});

test('un événement émis deux fois est détecté', () => {
  const doublee = LOCATIONS_CONFORMES + LOCATIONS_CONFORMES.split('\n')[0] + '\n';
  const r = controler(lireLignes(doublee), lireLignes(PARC_CONFORME));
  assert.ok(echecs(r).includes('location.ouverte : une seule fois, en INFO'));
});

test('un refus écrit en ERROR au lieu de WARN est détecté', () => {
  const faux = LOCATIONS_CONFORMES.replace('"level":"WARN","location.motif":"abonne_refuse"',
    '"level":"ERROR","location.motif":"abonne_refuse"');
  const r = controler(lireLignes(faux), lireLignes(PARC_CONFORME));
  assert.ok(echecs(r).includes('location.echec : trois refus, tous en WARN'));
});

test('un montant écrit comme une chaîne (non typé) est détecté', () => {
  const faux = LOCATIONS_CONFORMES.replace('"location.montant":1.05', '"location.montant":"1.05"');
  const r = controler(lireLignes(faux), lireLignes(PARC_CONFORME));
  assert.ok(echecs(r).some((l) => l.startsWith('location.cloturee : champs typés')));
});
