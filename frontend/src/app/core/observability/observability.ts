/**
 * Les spans du navigateur (étape B2, grille A1, ligne 8).
 *
 * <p>C'est la seule porte par laquelle le frontal parle de traces. Le magasin dit
 * seulement « ce travail est un geste de l'utilisateur » et, s'il échoue, « voici
 * sa catégorie » : il ne voit aucun type d'OpenTelemetry.</p>
 *
 * <p>Ce fichier n'importe que <code>@opentelemetry/api</code>, stable en 1.x et
 * épinglée en 1.9.1 (la 1.10.0 n'est pas acceptée par le SDK du navigateur 2.12).
 * Tant qu'aucun fournisseur n'est installé, l'API rend des spans qui n'émettent rien :
 * en B2, ces spans ne sont donc visibles que dans les tests. Le SDK, l'exportateur et
 * l'instrumentation de <code>fetch</code> arriveront en B3, dans un seul fichier, sans
 * toucher à celui-ci ni au magasin.</p>
 */
import { Injectable } from '@angular/core';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';

import { Champs } from './journal';

/** Ce que le travail d'un geste peut faire de son span, sans le connaître. */
export interface GesteEnCours {
  /** L'identifiant de la trace du geste, lu pendant que son span est actif. */
  readonly traceId: string;

  /**
   * Marque le geste en échec : le span passe en ERROR, avec la catégorie pour
   * description, et reçoit les champs en attributs. On n'y passe que des catégories
   * et des codes, jamais un message ni la demande envoyée.
   */
  echouer(categorie: string, champs: Champs): void;
}

@Injectable({ providedIn: 'root' })
export class Observability {
  private readonly tracer = trace.getTracer('hai913i.tp3.frontal', '1.0.0');

  /**
   * Exécute le travail d'un geste dans un span nommé d'après ce geste.
   *
   * <p>Un span par geste, et non par requête : « louer » envoie un POST puis deux GET,
   * et l'instrumentation de <code>fetch</code> ne sait pas qu'ils viennent du même
   * clic. Le span couvre tout le travail, jusqu'à la fin de la promesse.</p>
   *
   * <p>Le span n'est courant que pendant la partie synchrone du travail : après le
   * premier <code>await</code>, le gestionnaire de contexte par défaut du navigateur
   * l'a perdu. Rattacher les requêtes suivantes au geste est l'affaire de B3, quand
   * il y aura des spans de requête à rattacher.</p>
   */
  async avecSpan<T>(nom: string, travail: (geste: GesteEnCours) => Promise<T>): Promise<T> {
    const span = this.tracer.startSpan(nom);
    const geste: GesteEnCours = {
      traceId: span.spanContext().traceId,
      echouer: (categorie, champs) => {
        span.setAttributes(champs);
        span.setStatus({ code: SpanStatusCode.ERROR, message: categorie });
      },
    };
    try {
      return await context.with(trace.setSpan(context.active(), span), () => travail(geste));
    } catch (cause) {
      //  Le magasin attrape ses propres échecs : arriver ici est inattendu. On
      //  n'enregistre pas l'exception, dont le message peut recopier une saisie.
      span.setStatus({ code: SpanStatusCode.ERROR, message: 'inattendu' });
      throw cause;
    } finally {
      span.end();
    }
  }
}
