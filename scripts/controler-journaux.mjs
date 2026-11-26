/**
 * Contrôle de bout en bout des journaux (point de contrôle A2).
 *
 * <p>Procédure, depuis la racine :</p>
 *
 *     rm -rf journaux                       (avant de démarrer : logback ajoute à la fin)
 *     node scripts/demarrer.mjs parc        (terminal 1)
 *     node scripts/demarrer.mjs locations   (terminal 2)
 *     node resources/scenarios.mjs
 *     node scripts/controler-journaux.mjs
 *
 * <p>Après les sept scénarios sur des services frais, on attend exactement :
 * dans locations.log, un <code>location.ouverte</code>, un <code>location.cloturee</code>
 * et trois <code>location.echec</code> en WARN ; dans parc.log, deux
 * <code>parc.mouvement_refuse</code>. Chaque ligne doit être un objet JSON.</p>
 *
 * <p>Code de sortie : 0 si tout est conforme, 1 sinon, 2 si un fichier manque.</p>
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { fichierJournal } from './lib.mjs';

/** Lit un fichier JSON ligne par ligne ; une ligne illisible est signalée, pas ignorée. */
export function lireLignes(texte) {
  const lignes = [];
  const illisibles = [];
  texte.split('\n').forEach((brute, i) => {
    if (brute.trim() === '') return;
    try {
      lignes.push(JSON.parse(brute));
    } catch {
      illisibles.push(i + 1);
    }
  });
  return { lignes, illisibles };
}

const evenements = (lignes, nom) => lignes.filter((l) => l.message === nom);
const motifs = (lignes, cle) => lignes.map((l) => l[cle]).sort();

/**
 * Compare les journaux à ce que les sept scénarios doivent produire.
 *
 * @return la liste des contrôles, chacun { libelle, ok, obtenu }
 */
export function controler(locations, parc) {
  const resultats = [];
  const verifier = (libelle, ok, obtenu) => resultats.push({ libelle, ok, obtenu });

  verifier('locations : chaque ligne est du JSON', locations.illisibles.length === 0,
    locations.illisibles.length ? `lignes ${locations.illisibles.join(', ')}` : 'oui');
  verifier('parc : chaque ligne est du JSON', parc.illisibles.length === 0,
    parc.illisibles.length ? `lignes ${parc.illisibles.join(', ')}` : 'oui');

  const loc = locations.lignes;
  verifier('locations : 5 événements au total', loc.length === 5, loc.length);

  const ouvertes = evenements(loc, 'location.ouverte');
  verifier('location.ouverte : une seule fois, en INFO',
    ouvertes.length === 1 && ouvertes[0].level === 'INFO', ouvertes.length);
  verifier('location.ouverte : L-0001 depuis ST-COMEDIE',
    ouvertes[0]?.['location.reference'] === 'L-0001'
      && ouvertes[0]?.['location.station_depart'] === 'ST-COMEDIE',
    JSON.stringify(ouvertes[0] ?? null));

  const cloturees = evenements(loc, 'location.cloturee');
  verifier('location.cloturee : une seule fois, en INFO',
    cloturees.length === 1 && cloturees[0].level === 'INFO', cloturees.length);
  verifier('location.cloturee : champs typés (durée 1, montant 1.05, ST-ARCEAUX)',
    cloturees[0]?.['location.duree_minutes'] === 1
      && cloturees[0]?.['location.montant'] === 1.05
      && cloturees[0]?.['location.station_arrivee'] === 'ST-ARCEAUX',
    JSON.stringify(cloturees[0] ?? null));

  const echecs = evenements(loc, 'location.echec');
  verifier('location.echec : trois refus, tous en WARN',
    echecs.length === 3 && echecs.every((e) => e.level === 'WARN'),
    echecs.map((e) => e.level).join(', '));
  verifier('location.echec : motifs 409, 503 et 401',
    JSON.stringify(motifs(echecs, 'location.motif'))
      === JSON.stringify(['abonne_refuse', 'mouvement_refuse', 'parc_indisponible']),
    motifs(echecs, 'location.motif').join(', '));

  const refus = evenements(parc.lignes, 'parc.mouvement_refuse');
  verifier('parc : 2 événements au total', parc.lignes.length === 2, parc.lignes.length);
  verifier('parc.mouvement_refuse : aucun_velo et station_hors_service, en WARN',
    refus.length === 2 && refus.every((e) => e.level === 'WARN')
      && JSON.stringify(motifs(refus, 'parc.motif'))
        === JSON.stringify(['aucun_velo', 'station_hors_service']),
    motifs(refus, 'parc.motif').join(', '));

  return resultats;
}

function principal() {
  const lire = (nom) => {
    const chemin = fichierJournal(nom);
    if (!fs.existsSync(chemin)) {
      console.error(`fichier absent : ${chemin} (les services ont-ils été démarrés par demarrer.mjs ?)`);
      process.exit(2);
    }
    return lireLignes(fs.readFileSync(chemin, 'utf8'));
  };
  const resultats = controler(lire('locations'), lire('parc'));
  for (const r of resultats) {
    console.log(`  ${r.ok ? 'OK  ' : 'ECHEC'} ${r.libelle.padEnd(72)} ${r.ok ? '' : `obtenu : ${r.obtenu}`}`);
  }
  const echecs = resultats.filter((r) => !r.ok).length;
  console.log(echecs === 0
    ? `\nOK : journaux conformes (${resultats.length} contrôles).`
    : `\nECHEC : ${echecs} contrôle(s). Les journaux ont-ils été vidés avant de démarrer les services ?`);
  process.exitCode = echecs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  principal();
}
