/**
 * Les réglages de la télémétrie du navigateur (étape B3).
 *
 * <p>On teste la fonction pure qui dit quoi tracer et vers où propager. On ne teste
 * pas <code>demarrer()</code> : il installe des globaux et enveloppe
 * <code>fetch</code>. C'est l'essai de bout en bout, dans un vrai navigateur, qui le
 * prouve (une seule trace du clic au SQL).</p>
 */
import { configurationParDefaut } from '../configuration';
import { optionsFetch } from './telemetry-bootstrap';

const CONFIGURATION = configurationParDefaut();
const OPTIONS = optionsFetch(CONFIGURATION);

const correspond = (motifs: RegExp[], url: string) => motifs.some((m) => m.test(url));

describe('TelemetryBootstrap, réglages de fetch', () => {
  it('ignore les envois vers le Collector, pour ne pas tracer la télémétrie elle-même', () => {
    expect(correspond(OPTIONS.ignoreUrls, 'http://localhost:4318/v1/traces')).toBe(true);
    expect(correspond(OPTIONS.ignoreUrls, 'http://localhost:8080/locations')).toBe(false);
  });

  it('propage traceparent vers le service des locations, et vers lui seul', () => {
    const propage = (url: string) => correspond(OPTIONS.propagateTraceHeaderCorsUrls, url);
    expect(propage('http://localhost:8080/locations')).toBe(true);
    expect(propage('http://localhost:8080/stations')).toBe(true);
    expect(propage('http://localhost:8080/locations/L-0001/restitution')).toBe(true);
    //  Ni le parc, que le navigateur n'appelle jamais, ni une origine voisine.
    expect(propage('http://localhost:8081/stations')).toBe(false);
    expect(propage('http://localhost:80800/locations')).toBe(false);
    expect(propage('http://localhost:4318/v1/traces')).toBe(false);
    expect(propage('https://exemple.org/http://localhost:8080/')).toBe(false);
  });

  it('les points de l adresse sont lus comme des points, pas comme n importe quel caractère', () => {
    const options = optionsFetch({ ...CONFIGURATION, urlLocations: 'http://serveur.local:8080' });
    const propage = (url: string) => correspond(options.propagateTraceHeaderCorsUrls, url);
    expect(propage('http://serveur.local:8080/locations')).toBe(true);
    expect(propage('http://serveurXlocal:8080/locations')).toBe(false);
  });

  it('le frontal a son propre nom de service et exporte vers le récepteur OTLP/HTTP', () => {
    expect(CONFIGURATION.nomService).toBe('velos-frontend');
    expect(['locations', 'parc']).not.toContain(CONFIGURATION.nomService);
    expect(CONFIGURATION.urlCollecteur).toBe('http://localhost:4318/v1/traces');
  });
});
