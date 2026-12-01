/**
 * Contrôle de la corrélation entre journal et trace (point de contrôle B4).
 *
 * <p>Procédure, depuis la racine (détaillée dans le README) :</p>
 *
 *     rm -rf journaux                               (avant de démarrer : logback ajoute à la fin)
 *     docker compose -f observabilite/docker-compose.yml up -d
 *     node scripts/demarrer.mjs parc --agent        (terminal 1)
 *     node scripts/demarrer.mjs locations --agent   (terminal 2)
 *     node resources/scenarios.mjs
 *     cd frontend && npm start                      (terminal 3, facultatif)
 *     dans http://localhost:4200 : « Louer » sur une station, puis « Rendre »
 *     node scripts/controler-correlation.mjs [--trace <id>] [--jaeger http://localhost:16686]
 *
 * <p>Avec l'agent, chaque ligne du journal du métier (<code>journaux/locations.log</code>
 * et <code>journaux/parc.log</code>) porte le <code>trace_id</code> et le
 * <code>span_id</code> du span courant au moment où elle est écrite. Pour chaque
 * ligne, on demande sa trace à Jaeger et on vérifie que le span de même TraceId et de
 * même SpanId existe, que c'est bien le span de l'opération (et non son parent), et
 * qu'il porte les mêmes valeurs du métier que la ligne.</p>
 *
 * <p>Il imprime ensuite, côte à côte, une ligne <code>location.cloturee</code> et son
 * span <code>location.restitution</code> (la dernière, ou celle de la trace donnée par
 * <code>--trace</code>), la commande qui retrouve cette ligne à partir du seul
 * TraceId, et le TraceId du dernier geste « rendre » du navigateur vu dans Jaeger, à
 * comparer à la ligne <code>geste.termine</code> de la console du navigateur.</p>
 *
 * <p>Code de sortie : 0 si tout est conforme, 1 si un contrôle échoue,
 * 2 si un journal manque ou si Jaeger ne répond pas.</p>
 */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { lireLignes } from './controler-journaux.mjs';
import { aplatir, dedoublonner, SERVICE_FRONTAL } from './controler-traces.mjs';
import { fichierJournal } from './lib.mjs';

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

/** La ligne porte-t-elle un TraceId et un SpanId bien formés ? */
export const identifiee = (ligne) => TRACE_ID.test(ligne.trace_id ?? '') && SPAN_ID.test(ligne.span_id ?? '');

/**
 * Le span dans lequel chaque événement du métier doit avoir été écrit.
 *
 * <p>Les lignes des locations sont écrites dans la portée de nos spans manuels ;
 * <code>location.echec</code> nomme son opération dans <code>location.operation</code>.
 * Le refus du parc n'a pas de span à lui : il est écrit dans le SERVER de l'agent,
 * qui reçoit aussi l'événement du même nom.</p>
 *
 * @return { nom } ou { genre, evenement }, ou null pour une ligne hors du métier
 */
export function spanAttendu(ligne) {
  switch (ligne.message) {
    case 'location.ouverte':
      return { nom: 'location.ouverture' };
    case 'location.cloturee':
      return { nom: 'location.restitution' };
    case 'location.echec':
      return { nom: `location.${ligne['location.operation']}` };
    case 'parc.mouvement_refuse':
      return { genre: 'SERVER', evenement: 'parc.mouvement_refuse' };
    default:
      return null;
  }
}

/** Le span convient-il à ce qu'on attend pour la ligne ? */
const convient = (span, attendu) => Boolean(span) && Boolean(attendu)
  && (attendu.nom === undefined || span.nom === attendu.nom)
  && (attendu.genre === undefined || span.genre === attendu.genre)
  && (attendu.evenement === undefined || span.evenements.some((e) => e.nom === attendu.evenement));

/**
 * Les champs du métier (<code>location.*</code>, <code>parc.*</code>) que la ligne et
 * son span portent tous deux, et dont les valeurs diffèrent. Côté span, on lit ses
 * attributs et ceux de l'événement qui porte le nom de la ligne. On compare en texte :
 * l'API de Jaeger rend les entiers en chaîne.
 */
export function ecarts(ligne, span) {
  const cote = { ...span.attributs };
  for (const e of span.evenements.filter((x) => x.nom === ligne.message)) Object.assign(cote, e.attributs);
  return Object.keys(ligne)
    .filter((k) => /^(location|parc)\./.test(k) && k in cote && String(ligne[k]) !== String(cote[k]));
}

/** Pour chaque ligne, le span de même TraceId et même SpanId, ou null. */
export function apparier(lignes, spans) {
  const index = new Map(spans.map((s) => [`${s.traceId}/${s.spanId}`, s]));
  return lignes.map((ligne) => ({ ligne, span: index.get(`${ligne.trace_id}/${ligne.span_id}`) ?? null }));
}

/**
 * Les quatre contrôles du point B4, sur les paires { ligne, span } du métier.
 *
 * @return la liste des contrôles, chacun { libelle, ok, obtenu }
 */
export function controlerB4(paires) {
  const resultats = [];
  const verifier = (libelle, ok, obtenu) => resultats.push({ libelle, ok, obtenu });

  const sans = paires.filter((p) => !identifiee(p.ligne));
  verifier('chaque ligne du métier porte trace_id et span_id', paires.length > 0 && sans.length === 0,
    paires.length === 0 ? 'aucune ligne du métier' : `${sans.length} ligne(s) sans identifiant sur ${paires.length}`);
  //  Sans aucun identifiant, les trois contrôles suivants n'ont rien à examiner :
  //  on ne rend que le premier échec, qui donne la cause.
  if (sans.length === paires.length) return resultats;

  const avecIds = paires.filter((p) => !sans.includes(p));
  const perdues = avecIds.filter((p) => !p.span);
  verifier('chaque ligne retrouve son span dans Jaeger (même TraceId et SpanId)',
    perdues.length === 0,
    perdues.map((p) => `${p.ligne.message} ${p.ligne.trace_id}/${p.ligne.span_id}`).join(', '));

  const ailleurs = paires.filter((p) => p.span && !convient(p.span, spanAttendu(p.ligne)));
  verifier('chaque ligne est écrite dans le span attendu', ailleurs.length === 0,
    ailleurs.map((p) => `${p.ligne.message} dans ${p.span.genre} ${p.span.nom}`).join(', '));

  const differentes = paires.filter((p) => p.span && ecarts(p.ligne, p.span).length > 0);
  verifier('ligne et span portent les mêmes valeurs du métier', differentes.length === 0,
    differentes.map((p) => `${p.ligne.message} : ${ecarts(p.ligne, p.span).join(', ')}`).join(' ; '));

  return resultats;
}

/**
 * La paire à montrer côte à côte : la ligne <code>location.cloturee</code> de la trace
 * demandée, ou la dernière ; à défaut, la dernière ligne de cette trace. Seules les
 * lignes qui portent leurs identifiants comptent.
 */
export function paireAMontrer(paires, traceId) {
  const identifiees = paires.filter((p) => identifiee(p.ligne));
  const candidates = traceId ? identifiees.filter((p) => p.ligne.trace_id === traceId) : identifiees;
  return candidates.filter((p) => p.ligne.message === 'location.cloturee').at(-1) ?? candidates.at(-1) ?? null;
}

/** Le plus récent span racine geste.rendre du navigateur, ou null. */
export function dernierGesteRendre(spans) {
  return spans
    .filter((s) => s.service === SERVICE_FRONTAL && s.nom === 'geste.rendre' && !s.parentSpanId)
    .sort((a, b) => b.debut - a.debut)[0] ?? null;
}

async function lireJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  //  Une trace inconnue de Jaeger (effacée par un redémarrage) n'est pas une panne.
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Jaeger a répondu ${r.status} pour ${url}`);
  return r.json();
}

async function principal() {
  const args = process.argv.slice(2);
  const option = (nom) => {
    const i = args.indexOf(nom);
    return i !== -1 && args[i + 1] ? args[i + 1] : null;
  };
  const jaeger = option('--jaeger') ?? 'http://localhost:16686';
  const traceDemandee = option('--trace');

  const lignes = [];
  for (const nom of ['locations', 'parc']) {
    const chemin = fichierJournal(nom);
    if (!fs.existsSync(chemin)) {
      console.error(`fichier absent : ${chemin} (les services ont-ils été démarrés par demarrer.mjs ?)`);
      process.exitCode = 2;
      return;
    }
    for (const l of lireLignes(fs.readFileSync(chemin, 'utf8')).lignes) {
      if (spanAttendu(l)) lignes.push({ ...l, fichier: `journaux/${nom}.log` });
    }
  }

  //  Sans agent, aucune ligne n'a d'identifiant : inutile d'interroger Jaeger.
  if (lignes.length > 0 && !lignes.some(identifiee)) {
    const [premier] = controlerB4(lignes.map((ligne) => ({ ligne, span: null })));
    console.log(`  ECHEC ${premier.libelle.padEnd(68)} obtenu : ${premier.obtenu}`);
    console.log('\nECHEC : aucune ligne ne porte trace_id. Les services ont-ils été démarrés avec --agent, ' +
      'et les journaux vidés avant ?');
    process.exitCode = 1;
    return;
  }

  const spans = [];
  let frontal = [];
  try {
    for (const t of new Set(lignes.map((l) => l.trace_id).filter((t) => TRACE_ID.test(t ?? '')))) {
      spans.push(...aplatir((await lireJson(`${jaeger}/api/v3/traces/${t}`)) ?? {}));
    }
    const min = new Date(Date.now() - 3600_000).toISOString();
    const max = new Date(Date.now() + 60_000).toISOString();
    frontal = aplatir((await lireJson(`${jaeger}/api/v3/traces?query.service_name=${SERVICE_FRONTAL}` +
      `&query.start_time_min=${min}&query.start_time_max=${max}&query.num_traces=500`)) ?? {});
  } catch (e) {
    console.error(`Jaeger injoignable sur ${jaeger} : ${e.message}`);
    console.error('La chaîne est-elle lancée ? docker compose -f observabilite/docker-compose.yml up -d');
    process.exitCode = 2;
    return;
  }

  const paires = apparier(lignes, dedoublonner(spans));
  const resultats = controlerB4(paires);
  for (const r of resultats) {
    console.log(`  ${r.ok ? 'OK  ' : 'ECHEC'} ${r.libelle.padEnd(68)} ${r.ok ? '' : `obtenu : ${r.obtenu}`}`);
  }

  const montree = paireAMontrer(paires, traceDemandee);
  if (montree) {
    const { ligne, span } = montree;
    console.log(`\nJournal  ${ligne.fichier}  ${ligne.message}  trace_id=${ligne.trace_id}  span_id=${ligne.span_id}`);
    console.log(span
      ? `Span     ${span.service} ${span.genre} ${span.nom}  traceId=${span.traceId}  spanId=${span.spanId}`
      : 'Span     introuvable dans Jaeger');
    console.log(`\nLa ligne, retrouvée à partir du seul TraceId :\n` +
      `  node examples/relier-journal-trace.mjs --journal ${ligne.fichier} --trace ${ligne.trace_id}`);
  } else if (traceDemandee) {
    console.log(`\nAucune ligne du métier ne porte trace_id=${traceDemandee}.`);
  }

  const rendre = dernierGesteRendre(dedoublonner(frontal));
  if (rendre) {
    const ligne = lignes.find((l) => l.trace_id === rendre.traceId && l.message === 'location.cloturee');
    console.log(`\nDernier geste « rendre » du navigateur vu dans Jaeger (dernière heure, ` +
      `peut-être d'une exécution précédente) : TraceId ${rendre.traceId}` +
      `${ligne ? ` (location.cloturee ${ligne['location.reference']} dans ${ligne.fichier})` : ''}`);
    console.log('À comparer au trace_id de la ligne geste.termine dans la console du navigateur.');
  }

  const echecs = resultats.filter((r) => !r.ok).length;
  console.log(echecs === 0
    ? `\nOK : chaque ligne du journal retrouve son span (${paires.length} lignes, ${resultats.length} contrôles).`
    : `\nECHEC : ${echecs} contrôle(s). Les journaux ont-ils été vidés avant de démarrer les services avec --agent, ` +
      'et la chaîne n\'a-t-elle pas été redémarrée depuis ? Juste après un geste, relancer dans quelques secondes.');
  process.exitCode = echecs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
