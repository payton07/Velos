/**
 * Les mêmes requêtes, sur les services d'origine puis sur les services transformés par
 * Spoon (bonus D1) : ce que la règle R-D1 ajoute aux traces.
 *
 *     node scripts/instrumenter-spoon.mjs tous     (une fois, pour construire les copies)
 *     docker compose -f observabilite/docker-compose.yml up -d
 *     node scripts/comparer-spoon.mjs [--jaeger http://localhost:16686]
 *
 * <p>Les ports 8080 et 8081 doivent être libres : le script démarre lui-même les
 * services, avec l'agent (les mêmes options que demarrer.mjs --agent). D'abord les jars
 * d'origine (parc/target/parc.jar, locations/target/locations.jar), puis les jars
 * transformés (target/spoon/&lt;service&gt;/target/&lt;service&gt;.jar). Chaque phase joue
 * les mêmes requêtes, chacune avec un en-tête traceparent dont le TraceId commence par
 * PREFIXE_SPOON, puis attend que Jaeger ait toutes ses traces avant d'arrêter les
 * services. Les journaux de ces services vont dans target/spoon/journaux/, jamais dans
 * journaux/. Tout ce que le script a démarré est arrêté, y compris en cas d'erreur.</p>
 *
 * <p>Les valeurs sont factices : aucune requête ne porte le mot de passe ni l'adresse du
 * jeu d'essai. L'ouverture est donc refusée (401) ; le rapport, la restitution et la
 * lecture visent une référence qui n'existe pas (L-9999).</p>
 *
 * <p>Il écrit preuves/spoon/comparaison.txt, seulement en code 0 et après avoir vérifié
 * qu'il ne contient ni le mot de passe ni l'adresse.</p>
 *
 * <p>Code de sortie : 0 si chaque requête a le même statut avant et après, égal à
 * l'attendu, si aucun span ne disparaît, si les spans ajoutés sont exactement ceux
 * qu'on attend, sans événement d'exception, et si l'événement parc.mouvement_refuse
 * reste sur le span SERVER du retrait ; 1 sinon, ou s'il y a une fuite ; 2 si un port
 * est pris, si Jaeger, le Collector, un jar ou l'agent manque, ou si une trace manque.</p>
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AGENT, RACINE, SERVICES, argumentsJvm, attendrePortLibre, attendrePortOuvert, attendreStabilite, dormir, existe,
  portOccupe,
} from './lib.mjs';
import { aplatir, dedoublonner } from './controler-traces.mjs';
import { fuites } from './requetes-hostiles.mjs';

/** Début du TraceId de nos traces : c'est ainsi qu'on les reconnaît dans Jaeger. */
export const PREFIXE_SPOON = 'd1d1d1d1';

export const DOSSIER_SPOON = path.join(RACINE, 'target', 'spoon');
export const FICHIER_COMPARAISON = path.join(RACINE, 'preuves', 'spoon', 'comparaison.txt');

/** Le jar d'un service pour une phase : « avant », celui d'origine ; « apres », la copie transformée. */
export function jarDe(nom, phase) {
  return phase === 'avant' ? SERVICES[nom].jar : path.join(DOSSIER_SPOON, nom, 'target', `${nom}.jar`);
}

/** Les six stations du parc (DonneesInitiales) : parc.disponibles est appelé une fois par station. */
const STATIONS = 6;

/**
 * Les requêtes jouées, avec leur statut attendu et les spans que la transformation doit
 * ajouter (nom et nombre). Les corps n'ont que des valeurs factices.
 */
export const REQUETES_SPOON = [
  { cas: 'locations : lister les stations', service: 'locations', methode: 'GET', chemin: '/stations', statut: 200,
    ajouts: { 'location.stations': 1, 'parc.stations': 1, 'parc.disponibles': STATIONS } },
  { cas: 'parc : lister les stations', service: 'parc', methode: 'GET', chemin: '/stations', statut: 200,
    ajouts: { 'parc.stations': 1, 'parc.disponibles': STATIONS } },
  { cas: 'locations : lister les locations', service: 'locations', methode: 'GET', chemin: '/locations', statut: 200,
    ajouts: { 'location.locations': 1 } },
  { cas: 'ouverture, abonné factice', service: 'locations', methode: 'POST', chemin: '/locations', statut: 401,
    corps: { codeStation: 'ST-COMEDIE', courriel: 'abonne.factice@exemple.org', motDePasse: 'valeur-factice' },
    ajouts: {} },
  { cas: 'rapport d\'une référence inconnue', service: 'locations', methode: 'GET', chemin: '/locations/L-9999/rapport',
    statut: 404, ajouts: {} },
  { cas: 'restitution d\'une référence inconnue', service: 'locations', methode: 'POST',
    chemin: '/locations/L-9999/restitution', corps: { codeStation: 'ST-COMEDIE' }, statut: 404, ajouts: {} },
  { cas: 'lecture d\'une référence inconnue', service: 'locations', methode: 'GET', chemin: '/locations/L-9999',
    statut: 404, ajouts: {} },
  { cas: 'parc : retrait à une station inconnue', service: 'parc', methode: 'POST', chemin: '/stations/ST-AILLEURS/retrait',
    statut: 404, ajouts: {}, evenement: 'parc.mouvement_refuse' },
  { cas: 'parc : lecture d\'une station inconnue', service: 'parc', methode: 'GET', chemin: '/stations/ST-AILLEURS',
    statut: 404, ajouts: {} },
];

const hex = (octets) => Buffer.from(octets).toString('hex');

/** Un traceparent W3C dont le TraceId commence par PREFIXE_SPOON (20 octets : 12 pour le TraceId, 8 pour le parent). */
export function nouveauTraceparent(octets = crypto.randomBytes(20)) {
  if (!octets || octets.length < 20) throw new Error('nouveauTraceparent : 20 octets attendus');
  const traceId = `${PREFIXE_SPOON}${hex(octets.slice(0, 12))}`;
  let parent = hex(octets.slice(12, 20));
  if (/^0+$/.test(parent)) parent = '0000000000000001';
  return { traceId, traceparent: `00-${traceId}-${parent}-01` };
}

/** Le nombre de spans par nom. */
export function compterParNom(spans) {
  const n = {};
  for (const s of spans) n[s.nom] = (n[s.nom] ?? 0) + 1;
  return n;
}

/** Le span d'entrée : le SERVER dont le parent n'est pas dans la trace, le plus tôt. */
export function spanDEntree(spans) {
  const ids = new Set(spans.map((s) => s.spanId));
  return spans.filter((s) => s.genre === 'SERVER' && !ids.has(s.parentSpanId)).sort((a, b) => a.debut - b.debut)[0] ?? null;
}

const arrondi = (x) => Math.round(x * 10) / 10;

/**
 * Compare la trace d'une requête avant et après la transformation.
 *
 * @return { spansAvant, spansApres, ajoutes: { nom: n }, retires: { nom: n }, dureeAvant,
 *           dureeApres (ms, du span d'entrée), dureesAjoutes: { nom: { total, moyenne } },
 *           attributsAjoutes: [clés des attributs des spans ajoutés], exceptions (événements
 *           exception sur les spans ajoutés), evenementGarde (vrai si l'événement attendu est
 *           sur le span d'entrée après) }
 */
export function comparerTraces(avant, apres, requete = {}) {
  const na = compterParNom(avant);
  const nb = compterParNom(apres);
  const ajoutes = {};
  const retires = {};
  for (const nom of new Set([...Object.keys(na), ...Object.keys(nb)])) {
    const ecart = (nb[nom] ?? 0) - (na[nom] ?? 0);
    if (ecart > 0) ajoutes[nom] = ecart;
    if (ecart < 0) retires[nom] = -ecart;
  }
  const nouveaux = apres.filter((s) => ajoutes[s.nom] !== undefined && !na[s.nom]);
  const dureesAjoutes = {};
  for (const s of nouveaux) {
    const d = dureesAjoutes[s.nom] ?? { total: 0, n: 0 };
    d.total += s.fin - s.debut;
    d.n += 1;
    dureesAjoutes[s.nom] = d;
  }
  for (const d of Object.values(dureesAjoutes)) {
    d.moyenne = arrondi(d.total / d.n);
    d.total = arrondi(d.total);
    delete d.n;
  }
  const entreeAvant = spanDEntree(avant);
  const entreeApres = spanDEntree(apres);
  const evenementGarde = requete.evenement
    ? Boolean(entreeApres?.evenements.some((e) => e.nom === requete.evenement))
    : true;
  return {
    spansAvant: avant.length,
    spansApres: apres.length,
    ajoutes,
    retires,
    dureeAvant: entreeAvant ? arrondi(entreeAvant.fin - entreeAvant.debut) : null,
    dureeApres: entreeApres ? arrondi(entreeApres.fin - entreeApres.debut) : null,
    dureesAjoutes,
    attributsAjoutes: [...new Set(nouveaux.flatMap((s) => Object.keys(s.attributs)))].sort(),
    exceptions: nouveaux.reduce((n, s) => n + s.evenements.filter((e) => e.nom === 'exception').length, 0),
    evenementGarde,
  };
}

/** Les écarts d'une requête à ce qu'on attend ; vide si elle est conforme. */
export function ecartsDe(requete, statuts, c) {
  const e = [];
  if (statuts.avant !== requete.statut || statuts.apres !== requete.statut) {
    e.push(`statut ${statuts.avant} avant, ${statuts.apres} après (attendu ${requete.statut})`);
  }
  if (Object.keys(c.retires).length > 0) e.push(`span(s) disparu(s) : ${JSON.stringify(c.retires)}`);
  const trie = (o) => JSON.stringify(Object.entries(o).sort());
  if (trie(c.ajoutes) !== trie(requete.ajouts)) {
    e.push(`spans ajoutés ${JSON.stringify(c.ajoutes)}, attendus ${JSON.stringify(requete.ajouts)}`);
  }
  if (c.exceptions > 0) e.push(`${c.exceptions} événement(s) exception sur les spans ajoutés`);
  if (!c.evenementGarde) e.push(`${requete.evenement} n'est plus sur le span SERVER`);
  return e;
}

/** Les lignes imprimées pour une requête. */
export function formaterRequete(r, j) {
  const c = j.comparaison;
  const l = [`=== ${r.cas} : ${r.service} ${r.methode} ${r.chemin} ===`,
    `  statut        avant ${j.statuts.avant}   après ${j.statuts.apres}   (attendu ${r.statut})`,
    `  spans         avant ${c.spansAvant}   après ${c.spansApres}   (${c.spansApres - c.spansAvant >= 0 ? '+' : ''}${c.spansApres - c.spansAvant})`];
  const ajoutes = Object.entries(c.ajoutes);
  l.push(`  ajoutés       ${ajoutes.length ? ajoutes.map(([n, k]) => `${n} x${k}`).join(', ') : 'aucun'}`);
  l.push(`  durée         requête ${c.dureeAvant} ms avant, ${c.dureeApres} ms après`);
  for (const [nom, d] of Object.entries(c.dureesAjoutes)) {
    l.push(`                ${nom} : ${d.total} ms en tout, ${d.moyenne} ms en moyenne`);
  }
  if (c.attributsAjoutes.length) l.push(`  attributs     des spans ajoutés : ${c.attributsAjoutes.join(', ')}`);
  if (r.evenement) l.push(`  événement     ${r.evenement} sur le SERVER après : ${c.evenementGarde ? 'oui' : 'NON'}`);
  l.push(`  TraceId       avant ${j.traceIds.avant}   après ${j.traceIds.apres}`);
  for (const e of j.ecarts) l.push(`  ECHEC ${e}`);
  if (j.ecarts.length === 0) l.push('  OK');
  return l;
}

/** Le code de sortie. */
export function codeDeSortie(jouees, fuite = false) {
  if (jouees.length === 0 || jouees.some((j) => j.comparaison.spansAvant === 0 || j.comparaison.spansApres === 0)) return 2;
  if (fuite) return 1;
  return jouees.every((j) => j.ecarts.length === 0) ? 0 : 1;
}

/** Les ports que le script doit trouver libres, et ce qui doit déjà tourner. */
export function etatAvantDemarrage({ ports, jaeger, collector, jars, agent }) {
  const pris = Object.entries(ports).filter(([, occupe]) => occupe).map(([p]) => p);
  if (pris.length) {
    return `port(s) déjà pris : ${pris.join(', ')}. Arrêter les services (Ctrl-C dans leurs terminaux) : ce script démarre lui-même les deux versions.`;
  }
  if (!collector) return 'le Collector n\'écoute pas sur 4317 : docker compose -f observabilite/docker-compose.yml up -d';
  if (!jaeger) return 'Jaeger ne répond pas : docker compose -f observabilite/docker-compose.yml up -d';
  const absents = Object.entries(jars).filter(([, ok]) => !ok).map(([j]) => j);
  if (absents.length) {
    return `jar(s) absent(s) : ${absents.join(', ')}. Construire les services (§5) puis : node scripts/instrumenter-spoon.mjs tous`;
  }
  if (!agent) return 'agent OpenTelemetry absent : node resources/telecharger-agent.mjs';
  return null;
}

/** Envoie une requête avec son traceparent ; rend le statut (0 si la connexion échoue). */
function envoyer(r, traceparent) {
  const corps = r.corps ? JSON.stringify(r.corps) : undefined;
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port: SERVICES[r.service].port, method: r.methode, path: r.chemin,
      headers: { traceparent, ...(corps ? { 'Content-Type': 'application/json' } : {}) },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', () => resolve(0));
    req.setTimeout(20000, () => req.destroy(new Error('délai dépassé')));
    if (corps) req.write(corps);
    req.end();
  });
}

async function lireJaeger(jaeger, traceId) {
  const r = await fetch(`${jaeger}/api/v3/traces/${traceId}`, { signal: AbortSignal.timeout(10000) });
  if (r.status === 404) return [];
  if (!r.ok) throw new Error(`Jaeger a répondu ${r.status}`);
  return dedoublonner(aplatir(await r.json())).filter((s) => s.traceId === traceId);
}

/** Les JVM démarrées par ce script, pour les arrêter quoi qu'il arrive. */
const lancees = new Set();

async function demarrer(nom, phase) {
  const journal = path.join(DOSSIER_SPOON, 'journaux', `${nom}-${phase}.log`);
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  fs.rmSync(journal, { force: true });
  const argv = await argumentsJvm(nom, [`-Dlogging.file.name=${journal}`], { agent: true });
  argv[argv.length - 1] = jarDe(nom, phase);
  const sortie = fs.openSync(path.join(DOSSIER_SPOON, 'journaux', `${nom}-${phase}.console.txt`), 'w');
  const p = spawn('java', argv, { stdio: ['ignore', sortie, sortie] });
  lancees.add(p);
  p.on('exit', () => lancees.delete(p));
  const { port } = SERVICES[nom];
  if (!(await attendrePortOuvert(port, 90))) throw new Error(`${nom} (${phase}) n'écoute pas sur ${port} après 90 s`);
  //  Le port s'ouvre avant que Spring ait fini : on attend une première réponse.
  for (let i = 0; i < 60; i += 1) {
    if (await envoyer({ service: nom, methode: 'GET', chemin: '/stations' }, nouveauTraceparent().traceparent.replace(PREFIXE_SPOON, '00000000')) === 200) return;
    await dormir(500);
  }
  throw new Error(`${nom} (${phase}) ne répond pas sur /stations`);
}

async function arreterTout() {
  for (const p of [...lancees]) {
    const fin = new Promise((resolve) => p.once('exit', resolve));
    p.kill('SIGTERM');
    await Promise.race([fin, dormir(20000)]);
    if (lancees.has(p)) p.kill('SIGKILL');
  }
  await attendrePortLibre(SERVICES.locations.port, 20);
  await attendrePortLibre(SERVICES.parc.port, 20);
}

/** Une phase : démarrer, jouer, attendre Jaeger, arrêter. */
async function phase(nomPhase, jaeger) {
  console.log(`--- phase « ${nomPhase} » : ${['parc', 'locations'].map((n) => path.relative(RACINE, jarDe(n, nomPhase))).join(', ')} ---`);
  await demarrer('parc', nomPhase);
  await demarrer('locations', nomPhase);
  const jouees = [];
  for (const r of REQUETES_SPOON) {
    const { traceId, traceparent } = nouveauTraceparent();
    jouees.push({ traceId, statut: await envoyer(r, traceparent) });
  }
  const spans = new Map();
  await attendreStabilite(async () => {
    const tout = [];
    for (const j of jouees) {
      spans.set(j.traceId, await lireJaeger(jaeger, j.traceId));
      tout.push(...spans.get(j.traceId));
    }
    return tout;
  }, { essais: 30, pret: () => jouees.every((j) => (spans.get(j.traceId) ?? []).length > 0) });
  await arreterTout();
  return jouees.map((j) => ({ ...j, spans: spans.get(j.traceId) ?? [] }));
}

async function principal() {
  const args = process.argv.slice(2);
  const i = args.indexOf('--jaeger');
  const jaeger = i !== -1 && args[i + 1] ? args[i + 1] : 'http://localhost:16686';

  let jaegerOk = false;
  try {
    jaegerOk = (await fetch(`${jaeger}/api/v3/services`, { signal: AbortSignal.timeout(5000) })).ok;
  } catch {
    jaegerOk = false;
  }
  const jars = {};
  for (const nom of ['parc', 'locations']) {
    for (const ph of ['avant', 'apres']) jars[path.relative(RACINE, jarDe(nom, ph))] = await existe(jarDe(nom, ph));
  }
  const etat = etatAvantDemarrage({
    ports: { 8080: await portOccupe(8080), 8081: await portOccupe(8081) },
    jaeger: jaegerOk, collector: await portOccupe(4317), jars, agent: await existe(AGENT),
  });
  if (etat) {
    console.error(etat);
    process.exitCode = 2;
    return;
  }

  let avant;
  let apres;
  const interrompre = async () => {
    await arreterTout();
    process.exit(2);
  };
  process.once('SIGINT', interrompre);
  try {
    avant = await phase('avant', jaeger);
    apres = await phase('apres', jaeger);
  } catch (e) {
    console.error(`ECHEC : ${e.message}`);
    await arreterTout();
    process.exitCode = 2;
    return;
  } finally {
    await arreterTout();
    process.removeListener('SIGINT', interrompre);
  }

  const jouees = REQUETES_SPOON.map((r, k) => {
    const comparaison = comparerTraces(avant[k].spans, apres[k].spans, r);
    const statuts = { avant: avant[k].statut, apres: apres[k].statut };
    return { requete: r, statuts, comparaison, traceIds: { avant: avant[k].traceId, apres: apres[k].traceId },
      ecarts: ecartsDe(r, statuts, comparaison) };
  });

  const sortie = ['Les mêmes requêtes avant et après la transformation par Spoon (bonus D1)',
    'avant : jars d\'origine ; après : jars des copies transformées (target/spoon/) ; les deux avec l\'agent.',
    'durée : celle du span SERVER d\'entrée, en ms ; elle varie d\'une exécution à l\'autre.', ''];
  for (const j of jouees) sortie.push(...formaterRequete(j.requete, j), '');
  const total = (cote) => jouees.reduce((n, j) => n + j.comparaison[cote], 0);
  sortie.push(`Total : ${total('spansAvant')} spans avant, ${total('spansApres')} après (+${total('spansApres') - total('spansAvant')}).`);
  console.log(sortie.join('\n'));

  const texte = `${sortie.join('\n')}\n`;
  const trouvees = fuites(texte);
  const code = codeDeSortie(jouees, trouvees.length > 0);
  if (trouvees.length) {
    console.log(`\nECHEC : la sortie contiendrait une donnée saisie (${trouvees.length} motif(s)) ; rien n'est écrit.`);
  } else if (code === 0) {
    fs.mkdirSync(path.dirname(FICHIER_COMPARAISON), { recursive: true });
    fs.writeFileSync(FICHIER_COMPARAISON, texte, 'utf8');
    console.log(`\nOK : chaque requête a le même statut, aucun span ne disparaît, les spans ajoutés sont ceux attendus.`);
    console.log(`Sortie conservée dans ${path.relative(RACINE, FICHIER_COMPARAISON).split(path.sep).join('/')}.`);
  } else {
    console.log('\nECHEC : voir les lignes ECHEC ci-dessus. Rien n\'est écrit.');
  }
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
