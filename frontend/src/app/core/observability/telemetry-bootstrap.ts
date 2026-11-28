/**
 * Le démarrage d'OpenTelemetry dans le navigateur (étape B3).
 *
 * <p>La documentation d'OpenTelemetry dit l'instrumentation du navigateur
 * expérimentale : ses paquets et ses interfaces changent d'une version à l'autre.
 * On l'isole donc ici. C'est le seul fichier du frontal qui importe le SDK,
 * l'exportateur et l'instrumentation de <code>fetch</code> ; le reste de
 * l'application ne parle qu'à <code>@opentelemetry/api</code>, par
 * {@link Observability}. Changer de version ou de paquet ne touche qu'à ce fichier.</p>
 *
 * <p>Versions exactes, toutes de la ligne qui accepte l'API 1.9.1 : les versions
 * plus récentes de l'exportateur, des ressources et de l'instrumentation exigent
 * l'API 1.10, que <code>sdk-trace-web</code> 2.12 refuse.
 * <code>@opentelemetry/browser-instrumentation</code> 0.11.0 s'active par
 * <code>enable({ tracerProvider })</code> : plus besoin de
 * <code>registerInstrumentations</code> ni du paquet
 * <code>@opentelemetry/instrumentation</code>.</p>
 *
 * <p>On n'exporte que des traces, en OTLP/HTTP (JSON) vers le Collector, sous le nom
 * de service de la configuration. Ni journaux ni métriques : le journal du
 * navigateur reste la console (A2).</p>
 */
import { inject, Injectable } from '@angular/core';
import { FetchInstrumentation } from '@opentelemetry/browser-instrumentation/experimental/fetch';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, WebTracerProvider } from '@opentelemetry/sdk-trace-web';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';

import { CONFIGURATION, ConfigurationApplication } from '../configuration';

/** Une adresse lue telle quelle dans une expression régulière. */
const echapper = (texte: string) => texte.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Les deux réglages de l'instrumentation de <code>fetch</code>, tirés de la configuration. */
export interface OptionsFetch {
  readonly ignoreUrls: RegExp[];
  readonly propagateTraceHeaderCorsUrls: RegExp[];
}

/**
 * Ce que l'instrumentation de <code>fetch</code> trace et à qui elle envoie
 * l'en-tête <code>traceparent</code>.
 *
 * <ol>
 *   <li><b>ignoreUrls</b> : l'adresse du Collector. Sinon, chaque envoi de
 *       télémétrie serait lui-même tracé et produirait une nouvelle trace à
 *       exporter. Avec ces versions, l'exportateur contourne déjà
 *       l'instrumentation ; on l'écrit quand même, pour ne pas dépendre d'un détail
 *       interne d'un paquet expérimental.</li>
 *   <li><b>propagateTraceHeaderCorsUrls</b> : le service des locations. Il est
 *       sur une autre origine que la page (8080 contre 4200) ; sans cette
 *       autorisation, l'instrumentation crée bien son span mais n'ajoute pas
 *       l'en-tête, et on obtient deux traces au lieu d'une, sans aucune erreur.
 *       Le <code>/</code> final écarte une origine qui commencerait pareil
 *       (8080 suivi d'un autre chiffre).</li>
 * </ol>
 */
export function optionsFetch(configuration: ConfigurationApplication): OptionsFetch {
  return {
    ignoreUrls: [new RegExp('^' + echapper(configuration.urlCollecteur))],
    propagateTraceHeaderCorsUrls: [new RegExp('^' + echapper(configuration.urlLocations) + '/')],
  };
}

@Injectable({ providedIn: 'root' })
export class TelemetryBootstrap {
  private readonly configuration = inject(CONFIGURATION);
  private demarree = false;

  /**
   * Installe le fournisseur de traces et instrumente <code>fetch</code>.
   *
   * <p>Appelé une fois, au démarrage de l'application, avant la première requête.
   * Un second appel ne fait rien : <code>fetch</code> ne doit être enveloppé qu'une
   * fois.</p>
   */
  demarrer(): void {
    if (this.demarree) return;
    this.demarree = true;
    const configuration = this.configuration;

    const fournisseur = new WebTracerProvider({
      resource: resourceFromAttributes({
        [ATTR_SERVICE_NAME]: configuration.nomService,
        [ATTR_SERVICE_VERSION]: configuration.versionService,
      }),
      spanProcessors: [
        //  Un lot toutes les demi-secondes : la trace apparaît vite dans Jaeger
        //  pendant l'essai, sans un envoi par span.
        new BatchSpanProcessor(new OTLPTraceExporter({ url: configuration.urlCollecteur }), {
          scheduledDelayMillis: 500,
        }),
      ],
    });
    //  Fournisseur global : les spans de geste d'Observability passent par lui.
    //  Par défaut, register() installe aussi le propagateur W3C (traceparent) et
    //  le gestionnaire de contexte du navigateur (StackContextManager).
    fournisseur.register();

    new FetchInstrumentation(optionsFetch(configuration)).enable({ tracerProvider: fournisseur });
  }
}
