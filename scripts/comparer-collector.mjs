/**
 * Comparaison avant / après du traitement du Collector (bonus D2).
 *
 * <p>Le traitement est le processeur transform/confidentialite, né à l'étape C3
 * (observabilite/otel-collector-config.yaml). Pour montrer ce qu'il fait, on regarde
 * la même trace des deux côtés du Collector : l'« avant », tel que l'agent l'envoie,
 * et l'« après », tel que Jaeger le garde.</p>
 *
 * <p>L'avant vient du mode de comparaison (observabilite/docker-compose.comparaison.yml
 * et otel-collector-comparaison.yaml) : un second pipeline, traces/avant, recopie sans
 * traitement les traces dont le TraceId commence par PREFIXE_COMPARAISON vers un
 * récepteur OTLP/HTTP JSON que ce script ouvre sur le port 4319. L'après se lit dans
 * l'API v3 de Jaeger, par TraceId. Chaque requête jouée porte un en-tête traceparent
 * avec ce préfixe : l'agent continue la trace, et c'est le seul moyen de reconnaître
 * nos traces au milieu des autres, sans rien changer aux services.</p>
 *
 * <p>Procédure, depuis la racine, la chaîne lancée et les deux services démarrés avec
 * --agent (README, « Bonus : D2, faire travailler le Collector ») :</p>
 *
 *     docker compose -f observabilite/docker-compose.yml -f observabilite/docker-compose.comparaison.yml up -d --no-deps collector
 *     node scripts/comparer-collector.mjs [--ecoute 127.0.0.1] [--jaeger http://localhost:16686]
 *     docker compose -f observabilite/docker-compose.yml up -d --no-deps collector
 *
 * <p>Pour chaque requête, il imprime un tableau span / attribut / avant / après / effet,
 * le nombre de spans et la taille JSON de la trace de chaque côté. Il écrit dans
 * preuves/collector/ comparaison.txt et, par trace, &lt;traceId&gt;.avant.json et
 * &lt;traceId&gt;.apres.json, seulement en code 0 et après avoir vérifié qu'aucun ne
 * contient le mot de passe ni l'adresse du jeu d'essai ; sinon les preuves précédentes
 * sont gardées. Les valeurs piégées sont factices : rien de saisi
 * dans l'interface ne passe par ce script.</p>
 *
 * <p>Ce qu'on ignore en comparant, parce que cela diffère entre la réception directe
 * et Jaeger sans venir du Collector : l'ordre des attributs (Jaeger les trie), les
 * attributs que Jaeger ajoute lui-même, dont le nom commence par « @jaeger@ » (un
 * avertissement, parce que le parent donné par traceparent n'est pas dans la trace),
 * le découpage en lots et le champ flags, qu'aplatir() ne lit pas. Les attributs de
 * ressource ne sont pas comparés un à un : transform/confidentialite ne travaille
 * que sur les spans.</p>
 *
 * <p>Code de sortie : 0 si chaque effet attendu est observé, tous les autres attributs
 * identiques et le nombre de spans le même des deux côtés, sans fuite ; 1 sinon ; 2 si
 * un service ou Jaeger ne répond pas, si le port d'écoute est pris, ou si une trace
 * manque d'un côté (le Collector n'est pas en mode comparaison, par exemple).</p>
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RACINE, SERVICES, attendreStabilite, portOccupe } from './lib.mjs';
import { aplatir, dedoublonner } from './controler-traces.mjs';
import { fuites } from './requetes-hostiles.mjs';
import { etatRequis } from './scenarios-ajoutes.mjs';

/** Début du TraceId de nos traces : c'est sur lui que filtre le pipeline traces/avant. */
export const PREFIXE_COMPARAISON = 'd2d2d2d2';

/** Port du récepteur ouvert par ce script, celui du fragment de comparaison. */
export const PORT_ECOUTE = 4319;

/** Le dossier où l'on conserve la comparaison ; il n'est pas versionné. */
export const DOSSIER_COLLECTOR = path.join(RACINE, 'preuves', 'collector');

/** Les deux commandes qu'on rappelle : entrer dans le mode de comparaison, en sortir. */
export const ACTIVER = 'docker compose -f observabilite/docker-compose.yml '
  + '-f observabilite/docker-compose.comparaison.yml up -d --no-deps collector';
export const REVENIR = 'docker compose -f observabilite/docker-compose.yml up -d --no-deps collector';

/** Préfixe des attributs que Jaeger ajoute de lui-même : ils ne viennent pas du Collector. */
const AJOUTS_JAEGER = '@jaeger@';

/**
 * Les requêtes jouées, toutes vers le service des locations. Chacune vise une règle de
 * transform/confidentialite, avec une valeur factice ; `attendus` dit ce que le Collector
 * doit en faire : `retire`, `masque` (remplacé par REDACTED) ou `deja-masque` (REDACTED
 * des deux côtés : le service l'avait masqué avant le Collector).
 */
export const REQUETES_COMPARAISON = [
  {
    cas: 'en-têtes User-Agent et X-Forwarded-For', methode: 'GET', chemin: '/locations',
    entetes: { 'User-Agent': 'navigateur-factice/1.0', 'X-Forwarded-For': 'client-factice' },
    statut: 200,
    attendus: [{ cle: 'user_agent.original', effet: 'retire' }, { cle: 'client.address', effet: 'masque' }],
  },
  {
    //  Tomcat rejette %5C avant tout filtre de Spring : seul le Collector masque le chemin.
    cas: 'chemin rejeté par Tomcat (%5C)', methode: 'GET', chemin: '/locations/valeur-factice%5C',
    statut: 400, attendus: [{ cle: 'url.path', effet: 'masque' }],
  },
  {
    cas: 'méthode inventée', methode: 'FACTICE', chemin: '/locations',
    statut: 405, attendus: [{ cle: 'http.request.method_original', effet: 'masque' }],
  },
  {
    //  Un tiret bas rend le nom d'hôte mal formé : Tomcat répond 400, après l'ouverture
    //  du span par l'agent. Un nom bien formé (hote-factice) passerait en 200.
    cas: 'en-tête Host mal formé', methode: 'GET', chemin: '/locations', entetes: { Host: 'hote_factice' },
    statut: 400, attendus: [{ cle: 'server.address', effet: 'masque' }],
  },
  {
    //  Le filtre FiltreUrlTelemetrie du service masque déjà url.query : le Collector
    //  n'a plus rien à faire, et la comparaison doit le montrer.
    cas: 'paramètre d\'URL', methode: 'GET', chemin: '/locations?origine=demo',
    statut: 200, attendus: [{ cle: 'url.query', effet: 'deja-masque' }],
  },
];

const hex = (octets) => Buffer.from(octets).toString('hex');

/**
 * Un en-tête traceparent W3C dont le TraceId commence par PREFIXE_COMPARAISON.
 *
 * @param octets 20 octets : les 12 premiers complètent le TraceId, les 8 suivants
 *        donnent l'identifiant du parent (jamais nul, ce que la norme interdit)
 * @return { traceId, traceparent }
 */
export function nouveauTraceparent(octets = crypto.randomBytes(20)) {
  if (!octets || octets.length < 20) throw new Error('nouveauTraceparent : 20 octets attendus');
  const traceId = `${PREFIXE_COMPARAISON}${hex(octets.slice(0, 12))}`;
  let parent = hex(octets.slice(12, 20));
  if (/^0+$/.test(parent)) parent = '0000000000000001';
  return { traceId, traceparent: `00-${traceId}-${parent}-01` };
}

/** Ramène un corps OTLP ({ resourceSpans }) ou une réponse de Jaeger ({ result }) à la forme lue par aplatir(). */
const enReponse = (corps) => (corps?.result ? corps : { result: corps ?? {} });

/**
 * Les spans d'une trace, aplatis, dans un ou plusieurs corps OTLP reçus (l'avant) ou
 * dans une réponse de Jaeger (l'après). Un span reçu deux fois n'est compté qu'une fois.
 */
export function spansMarques(corpsOtlp, traceId) {
  const lots = (Array.isArray(corpsOtlp) ? corpsOtlp : [corpsOtlp]).map(enReponse);
  return dedoublonner(aplatir(lots)).filter((s) => s.traceId === traceId);
}

/** Ce qu'on compare d'un span, hors attributs : ce que le Collector ne devrait jamais toucher. */
const CHAMPS = ['nom', 'genre', 'service', 'tracer', 'statut', 'message', 'parentSpanId', 'debut', 'fin', 'evenements'];

const texte = (v) => (v === undefined ? '(absent)' : typeof v === 'string' ? v : JSON.stringify(v));

/** L'effet du Collector sur une valeur, vue avant puis après. */
function effetDe(avant, apres) {
  if (avant === undefined && apres === undefined) return 'identique';
  if (apres === undefined) return 'retire';
  if (avant === undefined) return 'ajoute';
  if (JSON.stringify(avant) === JSON.stringify(apres)) return apres === 'REDACTED' ? 'deja-masque' : 'identique';
  if (apres === 'REDACTED') return 'masque';
  return 'modifie';
}

/**
 * Compare les spans d'une trace des deux côtés du Collector, span par span (même
 * SpanId), attribut par attribut, puis les champs du span entre parenthèses
 * (« (nom) », « (fin) »...). Les attributs ajoutés par Jaeger sont ignorés.
 *
 * <p>Le span d'entrée (entree) est le span SERVER dont le parent n'est pas dans la
 * trace : celui qu'ouvre l'agent en recevant notre traceparent. C'est sur lui que
 * portent les effets attendus.</p>
 *
 * @return { lignes: [{ spanId, span, cle, avant, apres, effet }], manquants:
 *           [{ spanId, span, cote }], spansAvant, spansApres, entree }, cote valant
 *           « apres » pour un span reçu mais absent de Jaeger, « avant » sinon,
 *           entree le SpanId du span d'entrée (null s'il n'y en a pas)
 */
export function comparerSpans(avant, apres) {
  const lignes = [];
  const manquants = [];
  const parId = new Map(apres.map((s) => [s.spanId, s]));
  for (const a of avant) {
    const b = parId.get(a.spanId);
    if (!b) {
      manquants.push({ spanId: a.spanId, span: a.nom, cote: 'apres' });
      continue;
    }
    const cles = [...new Set([...Object.keys(a.attributs), ...Object.keys(b.attributs)])]
      .filter((k) => !k.startsWith(AJOUTS_JAEGER)).sort();
    for (const cle of cles) {
      lignes.push({ spanId: a.spanId, span: a.nom, cle, avant: a.attributs[cle], apres: b.attributs[cle],
        effet: effetDe(a.attributs[cle], b.attributs[cle]) });
    }
    for (const champ of CHAMPS) {
      if (JSON.stringify(a[champ]) !== JSON.stringify(b[champ])) {
        lignes.push({ spanId: a.spanId, span: a.nom, cle: `(${champ})`, avant: a[champ], apres: b[champ], effet: 'modifie' });
      }
    }
  }
  const idsAvant = new Set(avant.map((s) => s.spanId));
  for (const b of apres.filter((s) => !idsAvant.has(s.spanId))) {
    manquants.push({ spanId: b.spanId, span: b.nom, cote: 'avant' });
  }
  const entree = avant.filter((s) => s.genre === 'SERVER' && !idsAvant.has(s.parentSpanId))
    .sort((x, y) => x.debut - y.debut)[0]?.spanId ?? null;
  return { lignes, manquants, spansAvant: avant.length, spansApres: apres.length, entree };
}

/**
 * Confronte une comparaison aux effets attendus d'une requête.
 *
 * <p>Chaque effet attendu se vérifie sur le span d'entrée seul (comparaison.entree).
 * Tout autre changement, y compris du même attribut sur un autre span, est un écart.</p>
 *
 * @return { attendus: [{ cle, effet, ok, obtenu }], ecarts: [lignes changées
 *           sans être attendues], ok }, ok vrai si chaque effet attendu est observé,
 *         sans autre changement, sans span manquant, et avec autant de spans des deux côtés
 */
export function verifierAttendus(comparaison, attendus) {
  const visee = (l, cle) => l.spanId === comparaison.entree && l.cle === cle;
  const resultats = attendus.map(({ cle, effet }) => {
    const vue = comparaison.lignes.find((l) => visee(l, cle));
    return { cle, effet, ok: vue?.effet === effet,
      obtenu: comparaison.entree === null ? 'aucun span d\'entrée' : vue ? vue.effet : 'attribut absent' };
  });
  const ecarts = comparaison.lignes.filter((l) => !attendus.some((a) => visee(l, a.cle))
    && l.effet !== 'identique' && l.effet !== 'deja-masque');
  const ok = resultats.every((r) => r.ok) && ecarts.length === 0 && comparaison.manquants.length === 0
    && comparaison.spansAvant === comparaison.spansApres && comparaison.spansAvant > 0;
  return { attendus: resultats, ecarts, ok };
}

/**
 * Le document OTLP réduit à une trace : seuls ses spans, sans les ressources ni les
 * portées vides, et sans les attributs ajoutés par Jaeger. C'est ce qu'on mesure et
 * ce qu'on conserve, de la même façon des deux côtés.
 */
export function restreindre(corpsOtlp, traceId) {
  const resourceSpans = [];
  for (const corps of Array.isArray(corpsOtlp) ? corpsOtlp : [corpsOtlp]) {
    for (const rs of enReponse(corps).result.resourceSpans ?? []) {
      const scopeSpans = (rs.scopeSpans ?? []).map((ss) => ({
        ...ss,
        spans: (ss.spans ?? []).filter((s) => s.traceId === traceId).map((s) => ({
          ...s, attributes: (s.attributes ?? []).filter((a) => !a.key.startsWith(AJOUTS_JAEGER)),
        })),
      })).filter((ss) => ss.spans.length > 0);
      if (scopeSpans.length > 0) resourceSpans.push({ ...rs, scopeSpans });
    }
  }
  return { resourceSpans };
}

/** Taille en octets d'un document, sérialisé en JSON compact (UTF-8). */
export const taille = (document) => Buffer.byteLength(JSON.stringify(document), 'utf8');

const LIBELLES = {
  identique: 'identique', 'deja-masque': 'identique, déjà masqué par le service', masque: 'masqué',
  retire: 'retiré', ajoute: 'ajouté', modifie: 'modifié',
};

/** Coupe une valeur trop longue pour le tableau. */
const court = (v, n) => (v.length > n ? `${v.slice(0, n - 3)}...` : v);

/**
 * Le texte de la comparaison d'une trace : la requête, le tableau des attributs
 * changés ou attendus, puis le compte des attributs identiques, des spans et des tailles.
 *
 * @param t { requete, traceId, statut, comparaison, verification, tailles: { avant, apres } }
 */
export function formaterComparaison(t) {
  const { requete: r, comparaison: c, verification: v } = t;
  const sortie = [`=== ${r.cas} : ${r.methode} ${r.chemin}${r.entetes ? ` (${Object.entries(r.entetes)
    .map(([k, x]) => `${k}: ${x}`).join(', ')})` : ''} ===`,
  `statut ${t.statut} (attendu ${r.statut})   TraceId ${t.traceId}`, ''];
  const cles = new Set(r.attendus.map((a) => a.cle));
  const montrees = c.lignes.filter((l) => cles.has(l.cle) || (l.effet !== 'identique'));
  const largeurSpan = Math.max(4, ...montrees.map((l) => court(l.span, 30).length));
  const largeurCle = Math.max(8, ...montrees.map((l) => l.cle.length));
  sortie.push(`  ${'span'.padEnd(largeurSpan)}  ${'attribut'.padEnd(largeurCle)}  ${'avant'.padEnd(30)}  ${'après'.padEnd(12)}  effet`);
  for (const l of montrees) {
    sortie.push(`  ${court(l.span, 30).padEnd(largeurSpan)}  ${l.cle.padEnd(largeurCle)}  ${court(texte(l.avant), 30).padEnd(30)}  `
      + `${court(texte(l.apres), 12).padEnd(12)}  ${LIBELLES[l.effet]}`);
  }
  const identiques = c.lignes.filter((l) => l.effet === 'identique' && !cles.has(l.cle)).length;
  sortie.push(`  ${identiques} autre(s) attribut(s) identique(s) des deux côtés`);
  for (const m of c.manquants) {
    sortie.push(`  ECHEC span ${m.spanId} (${m.span}) absent ${m.cote === 'apres' ? 'de Jaeger' : 'de la réception directe'}`);
  }
  if (c.spansAvant !== c.spansApres) sortie.push(`  ECHEC nombre de spans : ${c.spansAvant} avant, ${c.spansApres} après`);
  sortie.push(`  spans : ${c.spansAvant} avant, ${c.spansApres} après   taille JSON : ${t.tailles.avant} octets avant, `
    + `${t.tailles.apres} après (${t.tailles.apres - t.tailles.avant >= 0 ? '+' : ''}${t.tailles.apres - t.tailles.avant})`);
  for (const a of v.attendus) {
    sortie.push(`  ${a.ok ? 'OK  ' : 'ECHEC'} ${a.cle} ${LIBELLES[a.effet] ?? a.effet}${a.ok ? '' : ` (obtenu : ${a.obtenu})`}`);
  }
  for (const e of v.ecarts) sortie.push(`  ECHEC changement non attendu : ${e.span} ${e.cle} (${LIBELLES[e.effet]})`);
  if (t.statut !== r.statut) sortie.push(`  ECHEC statut ${t.statut}, attendu ${r.statut}`);
  return sortie;
}

/**
 * Le code de sortie.
 *
 * @param traces [{ statut, requete, comparaison, verification }]
 * @param fuite vrai si une sortie contiendrait le mot de passe ou l'adresse
 * @return 2 si une trace manque d'un côté, 1 si un effet, un statut ou un compte de
 *         spans n'est pas celui attendu, ou s'il y a une fuite, 0 sinon
 */
export function codeDeSortie(traces, fuite = false) {
  if (traces.length === 0 || traces.some((t) => t.comparaison.spansAvant === 0 || t.comparaison.spansApres === 0)) return 2;
  if (fuite) return 1;
  return traces.every((t) => t.verification.ok && t.statut === t.requete.statut) ? 0 : 1;
}

/** On ne conserve des preuves que d'une comparaison réussie : en code 1 ou 2, on garde les précédentes. */
export const conserverPreuves = (code) => code === 0;
