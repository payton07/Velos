/**
 * Les fournisseurs de l'application.
 *
 * <ol>
 *   <li><b>la configuration</b> est un jeton injectable, pas une constante
 *       recopiée dans le code des fonctionnalités ;</li>
 *   <li><b>HttpClient</b> est fourni avec <code>withFetch()</code> : le
 *       transport est donc <code>fetch</code>, et non
 *       <code>XMLHttpRequest</code>. C'est <code>fetch</code> que la télémétrie
 *       instrumente (B3) : sans <code>withFetch()</code>, les requêtes passeraient
 *       par XHR, réussiraient toutes, et ne porteraient aucun
 *       <code>traceparent</code> ;</li>
 *   <li><b>la télémétrie du navigateur</b> démarre à l'initialisation, avant que
 *       la page n'envoie sa première requête.</li>
 * </ol>
 */
import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideHttpClient, withFetch } from '@angular/common/http';

import { CONFIGURATION, configurationParDefaut } from './core/configuration';
import { TelemetryBootstrap } from './core/observability/telemetry-bootstrap';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: CONFIGURATION, useFactory: () => configurationParDefaut() },
    provideHttpClient(withFetch()),
    provideAppInitializer(() => inject(TelemetryBootstrap).demarrer()),
  ],
};
