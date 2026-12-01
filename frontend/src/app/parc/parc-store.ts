/**
 * L'état de l'application et ses quatre gestes.
 *
 * <p>C'est la couche application du navigateur.
 * Elle sait ce que l'utilisateur veut faire,
 * enchaîne les appels au service dorsal,
 * et traduit le résultat en état affichable.
 * Elle ne connaît pas le DOM.</p>
 *
 * <p>Les composants ne font qu'afficher ce qu'elle expose et appeler ses
 * méthodes ; aucun composant n'appelle {@link ParcApi} directement.</p>
 *
 * <p>Journalisation (grille A1, ligne 8) : chaque geste se termine par
 * un seul événement, <code>geste.termine</code> (INFO) ou <code>geste.echec</code>
 * (WARN). On n'y met jamais la demande envoyée, ni le corps ou le message de
 * l'erreur : seulement le nom du geste et des catégories.</p>
 *
 * <p>Traces (étape B2, même ligne de la grille) : chaque geste ouvre un span
 * <code>geste.&lt;nom&gt;</code> qui couvre toutes ses requêtes. En échec, il passe
 * en ERROR et porte les mêmes catégories que <code>geste.echec</code>.</p>
 *
 * <p>Propagation (étape B3) : chaque requête est lancée dans le contexte du geste
 * ({@link GesteEnCours#dans}), y compris après un <code>await</code>. Son span
 * <code>fetch</code> a donc le geste pour parent, et l'en-tête
 * <code>traceparent</code> qu'elle envoie porte la trace du geste jusqu'aux
 * services.</p>
 *
 * <p>Corrélation (étape B4) : <code>geste.termine</code> et <code>geste.echec</code>
 * portent le <code>trace_id</code> et le <code>span_id</code> du span du geste, sous
 * les mêmes noms que le journal des services. Une recherche sur le TraceId relie la
 * ligne de la console du navigateur, la trace dans Jaeger et les lignes des services.</p>
 */
import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';

import { Champs, Journal } from '../core/observability/journal';
import { GesteEnCours, Observability } from '../core/observability/observability';
import { Echec, echecDepuis } from './parc-errors';
import { ParcApi } from './parc-api';
import { Location, Rapport, Station } from './parc-models';

/** Les quatre gestes de l'utilisateur, tels qu'ils sont nommés dans la télémétrie. */
export type NomGeste = 'rafraichir' | 'louer' | 'rendre' | 'voir_rapport';

export type Resultat =
  | { readonly etat: 'vide' }
  | { readonly etat: 'succes'; readonly message: string }
  | { readonly etat: 'echec'; readonly echec: Echec };

@Injectable({ providedIn: 'root' })
export class ParcStore {
  private readonly api = inject(ParcApi);
  private readonly journal = inject(Journal);
  private readonly observability = inject(Observability);

  private readonly _stations = signal<readonly Station[]>([]);
  private readonly _locations = signal<readonly Location[]>([]);
  private readonly _rapport = signal<Rapport | null>(null);
  private readonly _resultat = signal<Resultat>({ etat: 'vide' });
  private readonly _enCours = signal(false);

  readonly stations = this._stations.asReadonly();
  readonly locations = this._locations.asReadonly();
  readonly rapport = this._rapport.asReadonly();
  readonly resultat = this._resultat.asReadonly();
  readonly enCours = this._enCours.asReadonly();

  readonly locationsEnCours = computed(() =>
    this._locations().filter((l) => l.etat === 'EN_COURS'),
  );

  // Les quatre gestes

  /** Charge les stations, puis les locations (l'état initial de la page). */
  rafraichir(): Promise<void> {
    return this.geste('rafraichir', async (geste) => {
      const stations = await this.appeler(geste, this.api.stations());
      const locations = await this.appeler(geste, this.api.locations());
      this._stations.set(stations);
      this._locations.set(locations);
      const louables = stations.filter((s) => s.louable).length;
      return `${stations.length} stations, dont ${louables} louables`;
    });
  }

  louer(codeStation: string): Promise<void> {
    return this.geste('louer', async (geste) => {
      const location = await this.appeler(geste, this.api.ouvrir(codeStation));
      await this.recharger(geste);
      return `location ${location.reference} ouverte : vélo ${location.identifiantVelo}`;
    });
  }

  rendre(reference: string, codeStation: string): Promise<void> {
    return this.geste('rendre', async (geste) => {
      const location = await this.appeler(geste, this.api.restituer(reference, codeStation));
      await this.recharger(geste);
      return (
        `location ${location.reference} clôturée : ${location.dureeMinutes} min, ` +
        `${location.montant} €`
      );
    });
  }

  /** Le geste long. */
  voirRapport(reference: string): Promise<void> {
    return this.geste('voir_rapport', async (geste) => {
      const rapport = await this.appeler(geste, this.api.rapport(reference));
      this._rapport.set(rapport);
      return `rapport de ${rapport.reference} établi`;
    });
  }

  // l'enveloppe

  /**
   * Un geste de l'utilisateur générant un état d'attente d'un travail, un résultat,
   * et éventuellement un échec traduit.
   *
   * <p>Le geste entier se déroule dans son span : le travail, le journal et l'échec.
   * Le nom du span vient du geste, jamais de la route appelée.</p>
   */
  private async geste(
    nom: NomGeste,
    travail: (geste: GesteEnCours) => Promise<string>,
  ): Promise<void> {
    this._enCours.set(true);
    this._resultat.set({ etat: 'vide' });
    const debut = performance.now();
    await this.observability.avecSpan(`geste.${nom}`, async (geste) => {
      try {
        this._resultat.set({ etat: 'succes', message: await travail(geste) });
        this.journal.info('geste.termine', {
          'geste.nom': nom,
          'geste.duree_ms': Math.round(performance.now() - debut),
          ...geste.correlation,
        });
      } catch (cause) {
        const echec = echecDepuis(cause);
        this._resultat.set({ etat: 'echec', echec });
        //  Le statut n'existe que si le service a répondu : on l'omet sinon.
        //  Jamais echec.message : il recopie le détail de la réponse, qui peut
        //  contenir un code de station ou une référence saisis.
        const champs: Champs = {
          'echec.categorie': echec.categorie,
          ...(echec.statut === undefined ? {} : { 'echec.statut': echec.statut }),
        };
        //  Les identifiants vont au journal seulement : sur le span, ils
        //  existent déjà, ce ne sont pas des attributs.
        geste.echouer(echec.categorie, champs);
        this.journal.warn('geste.echec', { 'geste.nom': nom, ...champs, ...geste.correlation });
      } finally {
        this._enCours.set(false);
      }
    });
  }

  /** Recharge stations et locations après un geste qui les modifie. */
  private async recharger(geste: GesteEnCours): Promise<void> {
    this._stations.set(await this.appeler(geste, this.api.stations()));
    this._locations.set(await this.appeler(geste, this.api.locations()));
  }

  /**
   * Envoie une requête dans le contexte du geste. Avec <code>withFetch()</code>,
   * Angular appelle <code>fetch</code> au moment de la souscription, sans attente
   * intermédiaire : il suffit donc que la souscription ait lieu dans
   * <code>geste.dans</code>.
   */
  private appeler<T>(geste: GesteEnCours, source: Observable<T>): Promise<T> {
    return geste.dans(() => firstValueFrom(source));
  }
}