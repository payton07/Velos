/**
 * L'état de l'application, testé sans réseau.
 *
 * <p>Le magasin ne dépend que de {@link ParcApi}.
 * Un double de quelques lignes suffit donc à le piloter,
 * y compris dans ses cas d'échec.</p>
 */
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { context, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { StackContextManager } from '@opentelemetry/sdk-trace-web';
import { Observable, of, throwError } from 'rxjs';

import { Champs, Journal } from '../core/observability/journal';
import { MOT_DE_PASSE, ABONNE, ParcApi } from './parc-api';
import { ParcStore } from './parc-store';
import { Location, Station } from './parc-models';

const STATIONS: Station[] = [
  {
    code: 'ST-COMEDIE',
    nom: 'Place de la Comédie',
    capacite: 20,
    velosDisponibles: 7,
    horsService: false,
    louable: true,
  },
  {
    code: 'ST-PEYROU',
    nom: 'Promenade du Peyrou',
    capacite: 8,
    velosDisponibles: 5,
    horsService: true,
    louable: false,
  },
];

const EN_COURS: Location = {
  reference: 'L-0001',
  identifiantVelo: 'V-0006',
  codeDepart: 'ST-COMEDIE',
  codeArrivee: null,
  dureeMinutes: 0,
  montant: null,
  etat: 'EN_COURS',
};

const CLOTUREE: Location = {
  ...EN_COURS,
  codeArrivee: 'ST-ARCEAUX',
  dureeMinutes: 1,
  montant: 1.05,
  etat: 'CLOTUREE',
};

function configurer(api: Partial<ParcApi>) {
  TestBed.configureTestingModule({
    providers: [{ provide: ParcApi, useValue: api }],
  });
  return TestBed.inject(ParcStore);
}

describe('ParcStore', () => {
  it('part de l etat vide', () => {
    const store = configurer({});
    expect(store.resultat().etat).toBe('vide');
    expect(store.stations()).toEqual([]);
    expect(store.locations()).toEqual([]);
    expect(store.rapport()).toBeNull();
    expect(store.enCours()).toBe(false);
  });

  it('charge les stations et les locations, et compte les louables', async () => {
    const store = configurer({
      stations: () => of(STATIONS),
      locations: () => of([EN_COURS]),
    });

    await store.rafraichir();

    expect(store.stations()).toEqual(STATIONS);
    expect(store.locations()).toEqual([EN_COURS]);
    expect(store.resultat()).toEqual({
      etat: 'succes',
      message: '2 stations, dont 1 louables',
    });
    expect(store.enCours()).toBe(false);
  });

  it('ne retient comme en cours que les locations non cloturees', async () => {
    const store = configurer({
      stations: () => of(STATIONS),
      locations: () => of([EN_COURS, CLOTUREE]),
    });

    await store.rafraichir();

    expect(store.locationsEnCours()).toEqual([EN_COURS]);
  });

  it('annonce la reference et le velo apres une location', async () => {
    const store = configurer({
      stations: () => of(STATIONS),
      locations: () => of([EN_COURS]),
      ouvrir: () => of(EN_COURS),
    });

    await store.louer('ST-COMEDIE');

    const resultat = store.resultat();
    expect(resultat.etat).toBe('succes');
    if (resultat.etat === 'succes') {
      expect(resultat.message).toContain('L-0001');
      expect(resultat.message).toContain('V-0006');
    }
  });

  it('annonce la duree et le montant apres une restitution', async () => {
    const store = configurer({
      stations: () => of(STATIONS),
      locations: () => of([CLOTUREE]),
      restituer: () => of(CLOTUREE),
    });

    await store.rendre('L-0001', 'ST-ARCEAUX');

    const resultat = store.resultat();
    if (resultat.etat === 'succes') {
      expect(resultat.message).toContain('1 min');
      expect(resultat.message).toContain('1.05');
    } else {
      throw new Error('la restitution devait reussir');
    }
  });

  it('publie le rapport recu', async () => {
    const store = configurer({
      rapport: () =>
        of({
          reference: 'L-0001',
          codeDepart: 'ST-COMEDIE',
          indiceRotation: 100,
          locationsDepuis: 2,
        }),
    });

    await store.voirRapport('L-0001');

    expect(store.rapport()?.indiceRotation).toBe(100);
  });

  it('traduit un refus du service en echec lisible', async () => {
    const store = configurer({
      ouvrir: () =>
        throwError(
          () =>
            new HttpErrorResponse({
              status: 503,
              error: { detail: 'station hors service : ST-PEYROU' },
            }),
        ),
    });

    await store.louer('ST-PEYROU');

    const resultat = store.resultat();
    expect(resultat.etat).toBe('echec');
    if (resultat.etat === 'echec') {
      expect(resultat.echec.categorie).toBe('refus-du-service');
      expect(resultat.echec.statut).toBe(503);
      expect(resultat.echec.message).toContain('hors service');
    }
    expect(store.enCours()).toBe(false);
  });

  it('distingue un service injoignable d un refus', async () => {
    const store = configurer({
      stations: () => throwError(() => new HttpErrorResponse({ status: 0 })),
    });

    await store.rafraichir();

    const resultat = store.resultat();
    if (resultat.etat === 'echec') {
      expect(resultat.echec.categorie).toBe('injoignable');
    } else {
      throw new Error('un service arrete devait produire un echec');
    }
  });

  it('rend toujours la main, meme en echec', async () => {
    const store = configurer({
      rapport: () => throwError(() => new HttpErrorResponse({ status: 500 })),
    });

    await store.voirRapport('L-0001');

    expect(store.enCours()).toBe(false);
  });
});

/**
 * Les journaux des gestes (étape A2, grille A1, ligne 8).
 * Le journal est remplacé par un double qui retient chaque événement.
 */
describe('ParcStore, journal des gestes', () => {
  type Evenement = { niveau: 'info' | 'warn'; nom: string; champs: Champs };

  function configurerAvecJournal(api: Partial<ParcApi>) {
    const evenements: Evenement[] = [];
    const journal: Journal = {
      info: (nom: string, champs: Champs = {}) => evenements.push({ niveau: 'info', nom, champs }),
      warn: (nom: string, champs: Champs = {}) => evenements.push({ niveau: 'warn', nom, champs }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ParcApi, useValue: api },
        { provide: Journal, useValue: journal },
      ],
    });
    return { store: TestBed.inject(ParcStore), evenements };
  }

  it('un geste reussi produit un seul geste.termine en info', async () => {
    const { store, evenements } = configurerAvecJournal({
      stations: () => of(STATIONS),
      locations: () => of([EN_COURS]),
      ouvrir: () => of(EN_COURS),
    });

    await store.louer('ST-COMEDIE');

    expect(evenements).toHaveLength(1);
    expect(evenements[0].niveau).toBe('info');
    expect(evenements[0].nom).toBe('geste.termine');
    expect(evenements[0].champs['geste.nom']).toBe('louer');
    expect(typeof evenements[0].champs['geste.duree_ms']).toBe('number');
  });

  it('chaque geste porte son nom', async () => {
    const { store, evenements } = configurerAvecJournal({
      stations: () => of(STATIONS),
      locations: () => of([CLOTUREE]),
      restituer: () => of(CLOTUREE),
      rapport: () =>
        of({ reference: 'L-0001', codeDepart: 'ST-COMEDIE', indiceRotation: 100, locationsDepuis: 1 }),
    });

    await store.rafraichir();
    await store.rendre('L-0001', 'ST-ARCEAUX');
    await store.voirRapport('L-0001');

    expect(evenements.map((e) => e.champs['geste.nom'])).toEqual([
      'rafraichir',
      'rendre',
      'voir_rapport',
    ]);
  });

  it('un refus produit un seul geste.echec en warn, avec categorie et statut', async () => {
    const { store, evenements } = configurerAvecJournal({
      ouvrir: () =>
        throwError(
          () =>
            new HttpErrorResponse({
              status: 409,
              error: { detail: 'aucun vélo disponible à la station ST-GARE' },
            }),
        ),
    });

    await store.louer('ST-GARE');

    expect(evenements).toEqual([
      {
        niveau: 'warn',
        nom: 'geste.echec',
        champs: { 'geste.nom': 'louer', 'echec.categorie': 'refus-du-service', 'echec.statut': 409 },
      },
    ]);
  });

  it('un service injoignable omet le statut, qui n existe pas', async () => {
    const { store, evenements } = configurerAvecJournal({
      stations: () => throwError(() => new HttpErrorResponse({ status: 0 })),
    });

    await store.rafraichir();

    expect(evenements[0].champs).toEqual({
      'geste.nom': 'rafraichir',
      'echec.categorie': 'injoignable',
    });
  });

  it('aucun evenement ne contient le mot de passe, l adresse ni le message d erreur', async () => {
    const { store, evenements } = configurerAvecJournal({
      ouvrir: () =>
        throwError(
          () =>
            new HttpErrorResponse({
              status: 401,
              error: { detail: 'abonné ou mot de passe incorrect' },
            }),
        ),
    });

    await store.louer('ST-COMEDIE');

    const tout = JSON.stringify(evenements);
    expect(tout).not.toContain(MOT_DE_PASSE);
    expect(tout).not.toContain(ABONNE);
    expect(tout).not.toContain('incorrect');
  });
});

/**
 * Les requêtes d'un geste rattachées à son span (étape B3).
 *
 * <p>Le double de l'API crée un span « requête » au moment de la souscription, comme
 * l'instrumentation de <code>fetch</code> quand Angular appelle <code>fetch</code>.
 * Le gestionnaire de contexte est celui du navigateur.</p>
 */
describe('ParcStore, requêtes enfants du geste', () => {
  let exportateur: InMemorySpanExporter;

  beforeEach(() => {
    exportateur = new InMemorySpanExporter();
    trace.setGlobalTracerProvider(
      new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exportateur)] }),
    );
    context.setGlobalContextManager(new StackContextManager().enable());
  });

  afterEach(() => {
    trace.disable();
    context.disable();
  });

  /** Une réponse dont la souscription ouvre et ferme un span nommé d'après la requête. */
  function requete<T>(nom: string, valeur: T): Observable<T> {
    return new Observable<T>((abonne) => {
      trace.getTracer('requetes').startSpan(nom).end();
      abonne.next(valeur);
      abonne.complete();
    });
  }

  it('les trois requêtes de louer, avant et après les await, sont enfants de geste.louer', async () => {
    const store = configurer({
      ouvrir: () => requete('POST /locations', EN_COURS),
      stations: () => requete('GET /stations', STATIONS),
      locations: () => requete('GET /locations', [EN_COURS]),
    });

    await store.louer('ST-COMEDIE');

    const spans = exportateur.getFinishedSpans();
    const geste = spans.find((s) => s.name === 'geste.louer')!;
    const requetes = spans.filter((s) => s !== geste);
    expect(requetes.map((s) => s.name)).toEqual(['POST /locations', 'GET /stations', 'GET /locations']);
    for (const s of requetes) {
      expect(s.spanContext().traceId).toBe(geste.spanContext().traceId);
      expect(s.parentSpanContext?.spanId).toBe(geste.spanContext().spanId);
    }
  });

  /** Le magasin, avec un journal qui retient chaque événement (étape B4). */
  function configurerAvecJournal(api: Partial<ParcApi>) {
    const evenements: { nom: string; champs: Champs }[] = [];
    const journal: Journal = {
      info: (nom: string, champs: Champs = {}) => evenements.push({ nom, champs }),
      warn: (nom: string, champs: Champs = {}) => evenements.push({ nom, champs }),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ParcApi, useValue: api },
        { provide: Journal, useValue: journal },
      ],
    });
    return { store: TestBed.inject(ParcStore), evenements };
  }

  it('geste.termine de louer porte le trace_id et le span_id de geste.louer', async () => {
    const { store, evenements } = configurerAvecJournal({
      ouvrir: () => requete('POST /locations', EN_COURS),
      stations: () => requete('GET /stations', STATIONS),
      locations: () => requete('GET /locations', [EN_COURS]),
    });

    await store.louer('ST-COMEDIE');

    const geste = exportateur.getFinishedSpans().find((s) => s.name === 'geste.louer')!;
    expect(evenements).toHaveLength(1);
    expect(evenements[0].nom).toBe('geste.termine');
    expect(evenements[0].champs['trace_id']).toBe(geste.spanContext().traceId);
    expect(evenements[0].champs['span_id']).toBe(geste.spanContext().spanId);
  });

  it('geste.echec porte aussi les identifiants, que le span ne reçoit pas en attributs', async () => {
    const { store, evenements } = configurerAvecJournal({
      ouvrir: () => throwError(() => new HttpErrorResponse({ status: 409 })),
    });

    await store.louer('ST-GARE');

    const [geste] = exportateur.getFinishedSpans();
    expect(evenements).toEqual([
      {
        nom: 'geste.echec',
        champs: {
          'geste.nom': 'louer',
          'echec.categorie': 'refus-du-service',
          'echec.statut': 409,
          trace_id: geste.spanContext().traceId,
          span_id: geste.spanContext().spanId,
        },
      },
    ]);
    expect(geste.attributes).toEqual({ 'echec.categorie': 'refus-du-service', 'echec.statut': 409 });
  });
});
