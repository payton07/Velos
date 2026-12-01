/**
 * Les spans du navigateur (étape B2, grille A1, ligne 8).
 *
 * <p>C'est la seule porte par laquelle le frontal parle de traces. Le magasin dit
 * seulement « ce travail est un geste de l'utilisateur » et, s'il échoue, « voici
 * sa catégorie » : il ne voit aucun type d'OpenTelemetry.</p>
 *
 * <p>Ce fichier n'importe que <code>@opentelemetry/api</code>, stable en 1.x et
 * épinglée en 1.9.1 (la 1.10.0 n'est pas acceptée par le SDK du navigateur 2.12).
 * Tant qu'aucun fournisseur n'est installé, l'API rend des spans qui n'émettent rien.
 * Depuis B3, le fournisseur, l'exportateur et l'instrumentation de <code>fetch</code>
 * sont installés par {@link TelemetryBootstrap}, le seul fichier qui importe le SDK :
 * les spans de geste partent alors vers le Collector, avec les spans des requêtes
 * pour enfants.</p>
 */
import { Injectable } from '@angular/core';
import { context, isSpanContextValid, SpanStatusCode, trace } from '@opentelemetry/api';

import { Champs } from './journal';

/** Ce que le travail d'un geste peut faire de son span, sans le connaître. */
export interface GesteEnCours {
  /**
   * Les identifiants du span du geste, sous les noms du journal des services
   * (<code>trace_id</code>, <code>span_id</code>), à recopier dans le journal du
   * geste (étape B4). Ils sont lus une fois, à l'ouverture du span : après un
   * <code>await</code>, le contexte courant ne les donne plus. Vide quand aucun
   * fournisseur n'est installé : on n'écrit pas un identifiant nul.
   */
  readonly correlation: Champs;

  /**
   * Marque le geste en échec : le span passe en ERROR, avec la catégorie pour
   * description, et reçoit les champs en attributs. On n'y passe que des catégories
   * et des codes, jamais un message ni la demande envoyée.
   */
  echouer(categorie: string, champs: Champs): void;

  /**
   * Exécute f avec le span du geste pour contexte courant, même après un
   * <code>await</code>. Une requête lancée dans f a le geste pour parent.
   */
  dans<T>(f: () => T): T;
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
   * premier <code>await</code>, le gestionnaire de contexte du navigateur
   * (<code>StackContextManager</code>, sans zone) l'a perdu, et la requête suivante
   * ouvrirait une nouvelle trace. On calcule donc le contexte du geste une fois, au
   * début, et le travail le remet autour de chaque requête avec
   * {@link GesteEnCours#dans}.</p>
   */
  async avecSpan<T>(nom: string, travail: (geste: GesteEnCours) => Promise<T>): Promise<T> {
    const span = this.tracer.startSpan(nom);
    const contexteGeste = trace.setSpan(context.active(), span);
    const ids = span.spanContext();
    const geste: GesteEnCours = {
      correlation: isSpanContextValid(ids) ? { trace_id: ids.traceId, span_id: ids.spanId } : {},
      dans: (f) => context.with(contexteGeste, f),
      echouer: (categorie, champs) => {
        span.setAttributes(champs);
        span.setStatus({ code: SpanStatusCode.ERROR, message: categorie });
      },
    };
    try {
      return await context.with(contexteGeste, () => travail(geste));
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
