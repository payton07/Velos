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
 */
import { computed, inject, Injectable, signal } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';

import { Champs, Journal } from '../core/observability/journal';
import { Observability } from '../core/observability/observability';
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
    return this.geste('rafraichir', async () => {
      const stations = await this.appeler(this.api.stations());
      const locations = await this.appeler(this.api.locations());
      this._stations.set(stations);
      this._locations.set(locations);
      const louables = stations.filter((s) => s.louable).length;
      return `${stations.length} stations, dont ${louables} louables`;
    });
  }

  louer(codeStation: string): Promise<void> {
    return this.geste('louer', async () => {
      const location = await this.appeler(this.api.ouvrir(codeStation));
      await this.recharger();
      return `location ${location.reference} ouverte : vélo ${location.identifiantVelo}`;
    });
  }

  rendre(reference: string, codeStation: string): Promise<void> {
    return this.geste('rendre', async () => {
      const location = await this.appeler(this.api.restituer(reference, codeStation));
      await this.recharger();
      return (
        `location ${location.reference} clôturée : ${location.dureeMinutes} min, ` +
        `${location.montant} €`
      );
    });
  }

  /** Le geste long. */
  voirRapport(reference: string): Promise<void> {
    return this.geste('voir_rapport', async () => {
      const rapport = await this.appeler(this.api.rapport(reference));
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
  private async geste(nom: NomGeste, travail: () => Promise<string>): Promise<void> {
    this._enCours.set(true);
    this._resultat.set({ etat: 'vide' });
    const debut = performance.now();
    await this.observability.avecSpan(`geste.${nom}`, async (geste) => {
      try {
        this._resultat.set({ etat: 'succes', message: await travail() });
        this.journal.info('geste.termine', {
          'geste.nom': nom,
          'geste.duree_ms': Math.round(performance.now() - debut),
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
        geste.echouer(echec.categorie, champs);
        this.journal.warn('geste.echec', { 'geste.nom': nom, ...champs });
      } finally {
        this._enCours.set(false);
      }
    });
  }

  /** Recharge stations et locations après un geste qui les modifie. */
  private async recharger(): Promise<void> {
    this._stations.set(await this.appeler(this.api.stations()));
    this._locations.set(await this.appeler(this.api.locations()));
  }

  private appeler<T>(source: Observable<T>): Promise<T> {
    return firstValueFrom(source);
  }
}