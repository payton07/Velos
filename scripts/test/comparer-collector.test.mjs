/**
 * Tests de la comparaison avant / après du Collector (bonus D2), sur des corps OTLP
 * écrits à la main dans la forme que reçoit le récepteur du script (l'avant) et dans
 * celle que rend l'API v3 de Jaeger (l'après) : ni le Collector ni Jaeger n'ont besoin
 * de tourner.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  PREFIXE_COMPARAISON, REQUETES_COMPARAISON, codeDeSortie, comparerSpans, conserverPreuves, formaterComparaison,
  nouveauTraceparent, restreindre, spansMarques, taille, verifierAttendus,
} from '../comparer-collector.mjs';
import { fuites } from '../requetes-hostiles.mjs';

const T = `${PREFIXE_COMPARAISON}0123456789abcdef01234567`;
const AUTRE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const attr = (cle, v) => ({ key: cle, value: typeof v === 'number' ? { intValue: String(v) } : { stringValue: v } });
const span = (traceId, spanId, nom, attributs, parentSpanId = 'bbbbbbbbbbbbbbbb') => ({
  traceId, spanId, parentSpanId, name: nom, kind: 2, startTimeUnixNano: '1000000000', endTimeUnixNano: '3000000000',
  attributes: Object.entries(attributs).map(([k, v]) => attr(k, v)), status: {},
});
const corps = (...spans) => ({
  resourceSpans: [{
    resource: { attributes: [attr('service.name', 'locations')] },
    scopeSpans: [{ scope: { name: 'io.opentelemetry.tomcat-10.0' }, spans }],
  }],
});

/** Le span SERVER d'un GET /locations avec des en-têtes factices, tel que l'agent l'envoie. */
const SERVEUR_AVANT = {
  'http.request.method': 'GET', 'url.path': '/locations', 'server.address': '127.0.0.1',
  'client.address': 'client-factice', 'user_agent.original': 'navigateur-factice/1.0',
  'http.response.status_code': 200,
};
/** Le même, tel que Jaeger le garde après transform/confidentialite (attributs triés, avertissement ajouté). */
const SERVEUR_APRES = {
  'client.address': 'REDACTED', 'http.request.method': 'GET', 'http.response.status_code': 200,
  'server.address': '127.0.0.1', 'url.path': '/locations',
  '@jaeger@warnings': 'parent span ID=bbbbbbbbbbbbbbbb is not in the trace; skipping clock skew adjustment',
};
const JDBC = { 'db.system': 'h2', 'db.statement': 'select 1' };

const AVANT = [
  corps(span(T, '1111111111111111', 'GET /locations', SERVEUR_AVANT)),
  //  Un second lot de la même trace, et un span d'une autre trace : le filtre du
  //  Collector les laisserait passer ensemble si le préfixe était le même.
  corps(span(T, '2222222222222222', 'SELECT locations.location', JDBC, '1111111111111111'),
    span(AUTRE, '3333333333333333', 'GET /stations', {})),
];
const APRES = { result: corps(
  span(T, '1111111111111111', 'GET /locations', SERVEUR_APRES),
  span(T, '2222222222222222', 'SELECT locations.location', JDBC, '1111111111111111'),
) };

const REQUETE = REQUETES_COMPARAISON[0];

test('nouveauTraceparent : un en-tête W3C valide, au TraceId préfixé', () => {
  const octets = Buffer.from('000102030405060708090a0b0c0d0e0f10111213', 'hex');
  const { traceId, traceparent } = nouveauTraceparent(octets);
  assert.equal(traceId, `${PREFIXE_COMPARAISON}000102030405060708090a0b`);
  assert.equal(traceparent, `00-${traceId}-0c0d0e0f10111213-01`);
  assert.match(nouveauTraceparent().traceparent, new RegExp(`^00-${PREFIXE_COMPARAISON}[0-9a-f]{24}-[0-9a-f]{16}-01$`));
  assert.notEqual(nouveauTraceparent().traceId, nouveauTraceparent().traceId);
  //  Un parent nul est interdit par la norme : l'agent ignorerait l'en-tête.
  assert.equal(nouveauTraceparent(Buffer.alloc(20)).traceparent.split('-')[2], '0000000000000001');
  assert.throws(() => nouveauTraceparent(Buffer.alloc(10)));
});

test('le préfixe est celui du filtre du fragment, en hexadécimal minuscule', () => {
  assert.match(PREFIXE_COMPARAISON, /^[0-9a-f]{8}$/);
});

test('spansMarques : les spans d\'une trace, dans plusieurs corps reçus ou dans une réponse de Jaeger', () => {
  const avant = spansMarques(AVANT, T);
  assert.deepEqual(avant.map((s) => s.spanId), ['1111111111111111', '2222222222222222']);
  assert.equal(avant[0].service, 'locations');
  assert.equal(avant[0].attributs['user_agent.original'], 'navigateur-factice/1.0');
  assert.equal(spansMarques(APRES, T).length, 2);
  //  Un span reçu deux fois n'est compté qu'une fois.
  assert.equal(spansMarques([...AVANT, AVANT[0]], T).length, 2);
  assert.deepEqual(spansMarques(AVANT, 'ffffffffffffffffffffffffffffffff'), []);
  assert.deepEqual(spansMarques({}, T), []);
});

test('comparerSpans : masqué, retiré, identique ; les ajouts de Jaeger sont ignorés', () => {
  const c = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T));
  const effet = (cle) => c.lignes.find((l) => l.cle === cle)?.effet;
  assert.equal(effet('client.address'), 'masque');
  assert.equal(effet('user_agent.original'), 'retire');
  assert.equal(effet('url.path'), 'identique');
  assert.equal(effet('db.statement'), 'identique');
  assert.ok(!c.lignes.some((l) => l.cle.startsWith('@jaeger@')));
  assert.deepEqual(c.manquants, []);
  assert.equal(c.spansAvant, 2);
  assert.equal(c.spansApres, 2);
});

test('comparerSpans : ajouté, modifié, déjà masqué, champ du span changé, span manquant', () => {
  const a = spansMarques(corps(
    span(T, '1111111111111111', 'GET /locations', { 'url.query': 'REDACTED', 'url.path': '/a' }),
    span(T, '2222222222222222', 'SELECT', {}),
  ), T);
  const b = spansMarques(corps(
    span(T, '1111111111111111', 'GET', { 'url.query': 'REDACTED', 'url.path': '/b', nouveau: 'x' }),
    span(T, '4444444444444444', 'INSERT', {}),
  ), T);
  const c = comparerSpans(a, b);
  const effet = (cle) => c.lignes.find((l) => l.cle === cle)?.effet;
  assert.equal(effet('url.query'), 'deja-masque');
  assert.equal(effet('url.path'), 'modifie');
  assert.equal(effet('nouveau'), 'ajoute');
  assert.equal(effet('(nom)'), 'modifie');
  assert.deepEqual(c.manquants.map((m) => `${m.spanId} ${m.cote}`).sort(),
    ['2222222222222222 apres', '4444444444444444 avant']);
});

test('verifierAttendus : chaque effet attendu, et rien d\'autre', () => {
  const c = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T));
  const v = verifierAttendus(c, REQUETE.attendus);
  assert.ok(v.ok);
  assert.deepEqual(v.ecarts, []);
  //  Un effet attendu qui n'est pas celui observé.
  assert.ok(!verifierAttendus(c, [{ cle: 'client.address', effet: 'retire' }, { cle: 'user_agent.original', effet: 'retire' }]).ok);
  //  Un attribut attendu absent des deux côtés.
  const absent = verifierAttendus(c, [...REQUETE.attendus, { cle: 'url.query', effet: 'deja-masque' }]);
  assert.ok(!absent.ok);
  assert.equal(absent.attendus[2].obtenu, 'attribut absent');
  //  Un changement que la requête n'attendait pas : un écart.
  const ecart = verifierAttendus(c, [{ cle: 'client.address', effet: 'masque' }]);
  assert.ok(!ecart.ok);
  assert.deepEqual(ecart.ecarts.map((e) => e.cle), ['user_agent.original']);
  //  Un span manquant d'un côté.
  const manque = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T).slice(0, 1));
  assert.ok(!verifierAttendus(manque, REQUETE.attendus).ok);
});

test('chaque requête vise une règle du Collector, avec des valeurs factices, sans donnée du jeu d\'essai', () => {
  const vises = REQUETES_COMPARAISON.flatMap((r) => r.attendus.map((a) => a.cle)).sort();
  assert.deepEqual(vises, ['client.address', 'http.request.method_original', 'server.address',
    'url.path', 'url.query', 'user_agent.original']);
  for (const r of REQUETES_COMPARAISON) {
    const tout = [r.methode, r.chemin, ...Object.values(r.entetes ?? {})].join(' ');
    assert.deepEqual(fuites(decodeURIComponent(tout)), [], r.cas);
    assert.ok(r.attendus.every((a) => ['masque', 'retire', 'deja-masque'].includes(a.effet)), r.cas);
    assert.ok([200, 400, 405].includes(r.statut), r.cas);
  }
});

test('restreindre et taille : seule la trace, sans les ajouts de Jaeger, mesurée en octets UTF-8', () => {
  const avant = restreindre(AVANT, T);
  assert.equal(avant.resourceSpans.length, 2);
  assert.ok(!JSON.stringify(avant).includes(AUTRE));
  const apres = restreindre(APRES, T);
  assert.ok(!JSON.stringify(apres).includes('@jaeger@'));
  assert.equal(taille({ a: 'é' }), 10);
  assert.ok(taille(apres) < taille(avant), 'user_agent.original retiré : la trace rapetisse');
  assert.deepEqual(restreindre({}, T), { resourceSpans: [] });
});

test('formaterComparaison : tableau des attributs changés ou attendus, spans et tailles', () => {
  const c = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T));
  const lignes = formaterComparaison({ requete: REQUETE, traceId: T, statut: 200, comparaison: c,
    verification: verifierAttendus(c, REQUETE.attendus), tailles: { avant: 900, apres: 800 } });
  const texte = lignes.join('\n');
  assert.ok(texte.includes(T));
  assert.match(texte, /client\.address\s+client-factice\s+REDACTED\s+masqué/);
  assert.match(texte, /user_agent\.original\s+navigateur-factice\/1\.0\s+\(absent\)\s+retiré/);
  assert.ok(!/url\.path/.test(texte), 'un attribut identique et non attendu n\'est que compté');
  assert.match(texte, /spans : 2 avant, 2 après\s+taille JSON : 900 octets avant, 800 après \(-100\)/);
  assert.ok(!texte.includes('ECHEC'));
  const faux = formaterComparaison({ requete: REQUETE, traceId: T, statut: 500, comparaison: c,
    verification: verifierAttendus(c, [{ cle: 'client.address', effet: 'masque' }]), tailles: { avant: 1, apres: 1 } });
  assert.ok(faux.some((l) => l.includes('ECHEC changement non attendu')));
  assert.ok(faux.some((l) => l.includes('ECHEC statut 500')));
});

test('codeDeSortie : 2 si une trace manque d\'un côté, 1 sur un écart ou une fuite, 0 sinon', () => {
  const c = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T));
  const bonne = { requete: REQUETE, statut: 200, comparaison: c, verification: verifierAttendus(c, REQUETE.attendus) };
  assert.equal(codeDeSortie([bonne]), 0);
  assert.equal(codeDeSortie([bonne], true), 1);
  assert.equal(codeDeSortie([{ ...bonne, statut: 500 }]), 1);
  assert.equal(codeDeSortie([{ ...bonne, verification: { ...bonne.verification, ok: false } }]), 1);
  const sansAvant = comparerSpans([], spansMarques(APRES, T));
  assert.equal(codeDeSortie([bonne, { ...bonne, comparaison: sansAvant }]), 2);
  const sansApres = comparerSpans(spansMarques(AVANT, T), []);
  assert.equal(codeDeSortie([{ ...bonne, comparaison: sansApres }]), 2);
  assert.equal(codeDeSortie([]), 2);
});

test('verifierAttendus : l\'effet attendu porte sur le span d\'entrée, le même attribut changé ailleurs est un écart', () => {
  const avant = spansMarques(corps(
    span(T, '1111111111111111', 'GET', { 'url.path': '/locations/valeur-factice%5C' }),
    span(T, '2222222222222222', 'HTTP /error', { 'url.path': '/locations/valeur-factice%5C' }, '1111111111111111'),
  ), T);
  const apres = spansMarques(corps(
    span(T, '1111111111111111', 'GET', { 'url.path': 'REDACTED' }),
    span(T, '2222222222222222', 'HTTP /error', { 'url.path': 'REDACTED' }, '1111111111111111'),
  ), T);
  const c = comparerSpans(avant, apres);
  assert.equal(c.entree, '1111111111111111');
  const v = verifierAttendus(c, [{ cle: 'url.path', effet: 'masque' }]);
  assert.ok(v.attendus[0].ok, 'le span d\'entrée est bien masqué');
  assert.equal(v.ok, false);
  assert.deepEqual(v.ecarts.map((e) => `${e.spanId} ${e.cle}`), ['2222222222222222 url.path']);
  //  Sans span SERVER à la racine, aucun effet attendu ne peut être constaté.
  const interne = (l) => l.slice(1).map((x) => ({ ...x, genre: 'INTERNAL' }));
  const sansEntree = comparerSpans(interne(avant), interne(apres));
  assert.equal(sansEntree.entree, null);
  const r = verifierAttendus(sansEntree, [{ cle: 'url.path', effet: 'masque' }]);
  assert.equal(r.ok, false);
  assert.equal(r.attendus[0].obtenu, 'aucun span d\'entrée');
});

test('formaterComparaison : un span manquant ou des nombres de spans différents donnent des lignes ECHEC', () => {
  const c = comparerSpans(spansMarques(AVANT, T), spansMarques(APRES, T).slice(0, 1));
  const lignes = formaterComparaison({ requete: REQUETE, traceId: T, statut: 200, comparaison: c,
    verification: verifierAttendus(c, REQUETE.attendus), tailles: { avant: 1, apres: 1 } });
  assert.ok(lignes.some((l) => /^ {2}ECHEC span 2222222222222222 \(SELECT locations\.location\) absent de Jaeger$/.test(l)));
  assert.ok(lignes.some((l) => /^ {2}ECHEC nombre de spans : 2 avant, 1 après$/.test(l)));
});

test('conserverPreuves : on n\'écrit des preuves qu\'en code 0', () => {
  assert.equal(conserverPreuves(0), true);
  assert.equal(conserverPreuves(1), false);
  assert.equal(conserverPreuves(2), false);
});
