/**
 * Requêtes hostiles (point de contrôle A3).
 *
 * <p>Les scénarios n'envoient que des requêtes bien formées. Celles-ci glissent le
 * mot de passe et l'adresse du jeu d'essai partout où un cadriciel pourrait les
 * recopier : valeur refusée par la validation, JSON mal formé, code de station,
 * en-têtes, méthode, chemin, paramètre d'URL. Avant A3, plusieurs d'entre elles
 * faisaient sortir le mot de passe en clair dans journaux/locations.log.</p>
 *
 * <p>Procédure, depuis la racine, sur des services démarrés par demarrer.mjs :</p>
 *
 *     node resources/scenarios.mjs
 *     node scripts/controler-journaux.mjs       (avant : il compte les événements)
 *     node scripts/requetes-hostiles.mjs
 *     node resources/verifier-confidentialite.mjs --journaux journaux
 *
 * <p>Pour chaque requête, on vérifie le statut et que la réponse ne recopie rien.
 * Exception (`echo`) : un 404 rappelle à l'appelant la référence ou le code qu'il a
 * mis dans le chemin. C'est sa propre entrée, rendue à lui seul : ce n'est pas de la
 * télémétrie. Les journaux, eux, sont vérifiés sans exception.
 * On compte aussi les lignes ajoutées aux journaux : seules deux sont attendues,
 * et elles ne portent que des codes (voir ECART_ATTENDU).</p>
 *
 * <p>Code de sortie : 0 si tout est conforme, 1 sinon, 2 si un service ne répond pas.</p>
 */
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import { SERVICES, dormir, fichierJournal } from './lib.mjs';

/** Le mot de passe et l'adresse que l'interface et les scénarios envoient. */
export const SECRET = 'Zx9!Vole-Tandem';
export const ADRESSE = 'camille.rey@etu.umontpellier.fr';

const json = (objet) => JSON.stringify(objet);
const demande = (champs) => json({ codeStation: 'ST-COMEDIE', courriel: ADRESSE, motDePasse: SECRET, ...champs });

/**
 * Les requêtes. `service` désigne le destinataire ; `corps` est envoyé tel quel,
 * ce qui permet d'envoyer un JSON cassé.
 */
export const REQUETES = [
  { cas: 'adresse mal formée', chemin: '/locations', corps: demande({ courriel: 'camille.rey etu.umontpellier.fr' }), attendu: 400 },
  { cas: 'mot de passe dans le champ adresse', chemin: '/locations', corps: demande({ courriel: SECRET }), attendu: 400 },
  { cas: 'mot de passe en code de station', chemin: '/locations', corps: demande({ codeStation: SECRET }), attendu: 400 },
  { cas: 'adresse en code de station (rendu)', chemin: '/locations/L-0001/restitution', corps: json({ codeStation: ADRESSE }), attendu: 400 },
  { cas: 'JSON mal formé', chemin: '/locations', corps: demande({}).replace(`"${SECRET}"`, SECRET.replace(/[^A-Za-z0-9]/g, '')), attendu: 400 },
  { cas: 'JSON tronqué', chemin: '/locations', corps: demande({}).slice(0, -6), attendu: 400 },
  { cas: 'type faux', chemin: '/locations', corps: demande({ motDePasse: [SECRET] }), attendu: 400 },
  { cas: 'type de contenu piégé', chemin: '/locations', type: `application/${SECRET.replace(/[^A-Za-z0-9]/g, '')}`, corps: demande({}), attendu: 415 },
  //  Sur une lecture : sur une ouverture valide, la location serait créée AVANT le 406.
  { cas: 'en-tête Accept piégé', methode: 'GET', chemin: '/locations', accept: SECRET, attendu: 406 },
  { cas: 'méthode inventée', methode: SECRET.replace(/[^A-Za-z0-9]/g, '').toUpperCase(), chemin: '/locations', corps: '{}', attendu: 405 },
  { cas: 'chemin avec ..', methode: 'GET', chemin: `/locations/a/../${encodeURIComponent(SECRET)}`, attendu: 404, echo: true },
  { cas: 'en-tête Authorization', chemin: '/locations', autorisation: `Bearer ${SECRET}`, corps: demande({ codeStation: SECRET }), attendu: 400 },
  //  Bien formée, mais avec un mauvais mot de passe : 401, et UNE ligne location.echec
  //  sans station. Le paramètre d'URL est pour l'agent (partie B).
  { cas: 'mot de passe dans l\'URL', chemin: `/locations?motDePasse=${encodeURIComponent(SECRET)}`, corps: demande({ motDePasse: 'faux' }), attendu: 401 },
  //  Directement au parc, qui ne valide pas le code : 404, et UNE ligne
  //  parc.mouvement_refuse avec parc.station = « inconnue ».
  { cas: 'parc : retrait à une station-secret', service: 'parc', chemin: `/stations/${encodeURIComponent(SECRET)}/retrait`, corps: '', attendu: 404, echo: true },
  { cas: 'parc : lecture d\'une station-adresse', service: 'parc', methode: 'GET', chemin: `/stations/${encodeURIComponent(ADRESSE)}`, attendu: 404, echo: true },
  //  Étape C3 : Tomcat rejette en 400 une barre oblique (%2F) ou une barre inverse (%5C)
  //  codées, AVANT tout filtre de Spring. L'agent a déjà ouvert le span SERVER avec le
  //  chemin brut : seul le Collector peut encore le masquer.
  { cas: 'parc : chemin rejeté par Tomcat (%2F)', service: 'parc', chemin: `/stations/${SECRET}%2F/retrait`, corps: '', attendu: 400 },
  { cas: 'chemin rejeté par Tomcat (%5C)', methode: 'GET', chemin: `/locations/${SECRET}%5C`, attendu: 400 },
  //  Étape C3 : trois en-têtes que l'agent recopie en attributs du span SERVER.
  //  User-Agent devient user_agent.original, Host server.address, X-Forwarded-For et
  //  Forwarded client.address. Tomcat refuse un Host mal formé (400), mais l'agent a
  //  déjà ouvert le span. C'est le Collector qui les retire ou les masque.
  { cas: 'en-tête User-Agent piégé', methode: 'GET', chemin: '/locations', entetes: { 'User-Agent': `${SECRET} ${ADRESSE}` }, attendu: 200 },
  { cas: 'en-tête Host piégé (secret)', methode: 'GET', chemin: '/locations', entetes: { Host: SECRET }, attendu: 400 },
  { cas: 'en-tête Host piégé (adresse)', methode: 'GET', chemin: '/locations', entetes: { Host: ADRESSE }, attendu: 400 },
  { cas: 'en-tête X-Forwarded-For piégé', methode: 'GET', chemin: '/locations', entetes: { 'X-Forwarded-For': `${SECRET}, ${ADRESSE}` }, attendu: 200 },
  { cas: 'en-tête Forwarded piégé', methode: 'GET', chemin: '/locations', entetes: { Forwarded: `for="${SECRET}", for="${ADRESSE}"` }, attendu: 200 },
];

/** Lignes que ces requêtes doivent ajouter aux journaux, et pas une de plus. */
export const ECART_ATTENDU = { locations: 1, parc: 1 };

/** Ce qui ne doit apparaître ni dans une réponse ni dans une ligne de journal. */
export function fuites(texte) {
  const aiguilles = [SECRET, SECRET.slice(0, 8), ADRESSE, 'camille.rey', 'motDePasse',
    SECRET.replace(/[^A-Za-z0-9]/g, ''), SECRET.replace(/[^A-Za-z0-9]/g, '').toUpperCase()];
  return aiguilles.filter((a) => texte.includes(a) || texte.toLowerCase().includes(a.toLowerCase()));
}

/** Envoie une requête brute : node:http ne normalise ni le chemin ni la méthode. */
function envoyer(r) {
  const { port } = SERVICES[r.service ?? 'locations'];
  const headers = {};
  if (r.corps !== undefined) headers['Content-Type'] = r.type ?? 'application/json';
  if (r.accept) headers.Accept = r.accept;
  if (r.autorisation) headers.Authorization = r.autorisation;
  Object.assign(headers, r.entetes);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, method: r.methode ?? 'POST', path: r.chemin, headers,
    }, (res) => {
      let corps = '';
      res.setEncoding('utf8');
      res.on('data', (morceau) => { corps += morceau; });
      res.on('end', () => resolve({ statut: res.statusCode, corps }));
    });
    req.on('error', reject);
    req.setTimeout(20000, () => req.destroy(new Error('délai dépassé')));
    if (r.corps !== undefined) req.write(r.corps);
    req.end();
  });
}

const lignes = (nom) => {
  const chemin = fichierJournal(nom);
  return fs.existsSync(chemin) ? fs.readFileSync(chemin, 'utf8').split('\n').filter(Boolean) : [];
};

async function principal() {
  const avant = { locations: lignes('locations').length, parc: lignes('parc').length };
  let erreurs = 0;
  for (const r of REQUETES) {
    let reponse;
    try {
      reponse = await envoyer(r);
    } catch (e) {
      console.error(`service « ${r.service ?? 'locations'} » injoignable : ${e.message}`);
      process.exit(2);
    }
    const sorties = r.echo ? [] : fuites(reponse.corps);
    const ok = reponse.statut === r.attendu && sorties.length === 0;
    erreurs += ok ? 0 : 1;
    console.log(`  ${ok ? 'OK  ' : 'ECHEC'} ${r.cas.padEnd(42)} ${reponse.statut}`
      + `${reponse.statut === r.attendu ? '' : ` (attendu ${r.attendu})`}`
      + `${sorties.length ? ` réponse recopie : ${sorties.join(', ')}` : ''}`);
  }

  //  Logback écrit de façon asynchrone par rapport à la réponse : on lui laisse un instant.
  await dormir(500);
  for (const nom of ['locations', 'parc']) {
    const nouvelles = lignes(nom).slice(avant[nom]);
    const sorties = fuites(nouvelles.join('\n'));
    const ok = nouvelles.length === ECART_ATTENDU[nom] && sorties.length === 0;
    erreurs += ok ? 0 : 1;
    console.log(`  ${ok ? 'OK  ' : 'ECHEC'} ${`${nom}.log : ${ECART_ATTENDU[nom]} ligne(s) ajoutée(s), sans donnée saisie`.padEnd(42)} `
      + `${nouvelles.length}${sorties.length ? ` recopie : ${sorties.join(', ')}` : ''}`);
    for (const l of nouvelles) {
      const { message, ...reste } = JSON.parse(l);
      const champs = Object.entries(reste).filter(([k]) => k.startsWith('location.') || k.startsWith('parc.'));
      console.log(`         ${message} ${champs.map(([k, v]) => `${k}=${v}`).join(' ')}`);
    }
  }

  console.log(erreurs === 0
    ? `\nOK : ${REQUETES.length} requêtes hostiles, rien de saisi n'est ressorti.`
    : `\nECHEC : ${erreurs} contrôle(s).`);
  process.exitCode = erreurs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
