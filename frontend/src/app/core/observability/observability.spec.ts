/**
 * Les spans des gestes (étape B2, grille A1, ligne 8).
 *
 * <p>Le frontal n'installe aucun fournisseur en B2 : sans lui, l'API rend des spans
 * qui n'émettent rien. Le temps du test, on enregistre donc un fournisseur du SDK
 * qui garde les spans en mémoire, et on le retire après, pour ne pas gêner les
 * autres tests.</p>
 */
import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  ReadableSpan,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { StackContextManager } from '@opentelemetry/sdk-trace-web';
import { of, throwError } from 'rxjs';

import { ABONNE, MOT_DE_PASSE, ParcApi } from '../../parc/parc-api';
import { Location, Station } from '../../parc/parc-models';
import { ParcStore } from '../../parc/parc-store';
import { Observability } from './observability';

const STATIONS: Station[] = [
  {
    code: 'ST-COMEDIE',
    nom: 'Place de la Comédie',
    capacite: 20,
    velosDisponibles: 7,
    horsService: false,
    louable: true,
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

describe('Observability, un span par geste', () => {
  let exportateur: InMemorySpanExporter;

  beforeEach(() => {
    exportateur = new InMemorySpanExporter();
    const fournisseur = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exportateur)],
    });
    trace.setGlobalTracerProvider(fournisseur);
  });

  afterEach(() => {
    trace.disable();
  });

  function spans(): ReadableSpan[] {
    return exportateur.getFinishedSpans();
  }

  /** Le magasin, sur un double de l'API qui compte les requêtes envoyées. */
  function configurer(api: Partial<ParcApi>) {
    let requetes = 0;
    const compte: Partial<ParcApi> = {};
    for (const [nom, appel] of Object.entries(api)) {
      (compte as Record<string, unknown>)[nom] = (...args: unknown[]) => {
        requetes++;
        return (appel as (...a: unknown[]) => unknown)(...args);
      };
    }
    TestBed.configureTestingModule({ providers: [{ provide: ParcApi, useValue: compte }] });
    return { store: TestBed.inject(ParcStore), requetes: () => requetes };
  }

  it('un geste a trois requetes produit un seul span geste.louer', async () => {
    const { store, requetes } = configurer({
      ouvrir: () => of(EN_COURS),
      stations: () => of(STATIONS),
      locations: () => of([EN_COURS]),
    });

    await store.louer('ST-COMEDIE');

    expect(requetes()).toBe(3);
    expect(spans()).toHaveLength(1);
    const [span] = spans();
    expect(span.name).toBe('geste.louer');
    expect(span.instrumentationScope.name).toBe('hai913i.tp3.frontal');
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
    expect(span.attributes).toEqual({});
    expect(span.ended).toBe(true);
  });

  it('chacun des quatre gestes ouvre son span geste.<nom>', async () => {
    const { store } = configurer({
      stations: () => of(STATIONS),
      locations: () => of([CLOTUREE]),
      ouvrir: () => of(EN_COURS),
      restituer: () => of(CLOTUREE),
      rapport: () =>
        of({ reference: 'L-0001', codeDepart: 'ST-COMEDIE', indiceRotation: 100, locationsDepuis: 1 }),
    });

    await store.rafraichir();
    await store.louer('ST-COMEDIE');
    await store.rendre('L-0001', 'ST-ARCEAUX');
    await store.voirRapport('L-0001');

    expect(spans().map((s) => s.name)).toEqual([
      'geste.rafraichir',
      'geste.louer',
      'geste.rendre',
      'geste.voir_rapport',
    ]);
    //  Des noms de geste, jamais une route ni une référence.
    for (const s of spans()) {
      expect(s.name).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
    }
  });

  it('un refus met le span en ERROR avec la categorie, sans la demande ni le detail', async () => {
    const { store } = configurer({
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

    expect(spans()).toHaveLength(1);
    const [span] = spans();
    expect(span.name).toBe('geste.louer');
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: 'refus-du-service' });
    expect(span.attributes).toEqual({
      'echec.categorie': 'refus-du-service',
      'echec.statut': 409,
    });
    const tout = JSON.stringify({ attributs: span.attributes, statut: span.status, evenements: span.events });
    expect(tout).not.toContain('ST-GARE');
    expect(tout).not.toContain('aucun vélo');
    expect(tout).not.toContain(ABONNE);
    expect(tout).not.toContain(MOT_DE_PASSE);
    expect(span.events).toEqual([]);
  });

  it('un service injoignable omet le statut HTTP, qui n existe pas', async () => {
    const { store } = configurer({
      stations: () => throwError(() => new HttpErrorResponse({ status: 0 })),
    });

    await store.rafraichir();

    const [span] = spans();
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: 'injoignable' });
    expect(span.attributes).toEqual({ 'echec.categorie': 'injoignable' });
  });

  it('une promesse rejetee met le span en ERROR inattendu et rend la faute', async () => {
    const observability = TestBed.inject(Observability);
    const faute = new Error('ST-ZXVOLETANDEM introuvable');

    await expect(
      observability.avecSpan('geste.essai', async () => {
        throw faute;
      }),
    ).rejects.toBe(faute);

    const [span] = spans();
    expect(span.name).toBe('geste.essai');
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: 'inattendu' });
    //  Pas d'exception enregistrée : son message pourrait recopier une saisie.
    expect(span.events).toEqual([]);
    expect(JSON.stringify(span.attributes)).not.toContain('ZXVOLETANDEM');
    expect(span.ended).toBe(true);
  });

  it('le travail recoit le trace_id et le span_id de son span', async () => {
    const observability = TestBed.inject(Observability);

    const correlation = await observability.avecSpan('geste.essai', async (geste) => geste.correlation);

    const ids = spans()[0].spanContext();
    expect(correlation).toEqual({ trace_id: ids.traceId, span_id: ids.spanId });
    expect(correlation['trace_id']).toMatch(/^[0-9a-f]{32}$/);
    expect(correlation['span_id']).toMatch(/^[0-9a-f]{16}$/);
  });
});

/**
 * Le contexte du geste après un <code>await</code> (étape B3).
 *
 * <p>On installe le gestionnaire de contexte que <code>WebTracerProvider.register()</code>
 * installe dans le navigateur, puis on le retire. Les spans « requête » sont créés
 * directement par le test, comme l'instrumentation de <code>fetch</code> le fait au
 * moment de l'appel.</p>
 */
describe('Observability, contexte du geste après un await', () => {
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

  it('sans dans(), une requête après un await perd le geste ; avec dans(), elle le garde', async () => {
    const observability = TestBed.inject(Observability);
    const requetes = trace.getTracer('essai');

    await observability.avecSpan('geste.louer', async (geste) => {
      requetes.startSpan('avant').end();
      await Promise.resolve();
      requetes.startSpan('apres_sans_dans').end();
      geste.dans(() => requetes.startSpan('apres_dans').end());
    });

    const spans = exportateur.getFinishedSpans();
    const geste = spans.find((s) => s.name === 'geste.louer')!;
    const parent = (nom: string) => spans.find((s) => s.name === nom)!.parentSpanContext?.spanId;
    expect(parent('avant')).toBe(geste.spanContext().spanId);
    //  Le symptôme de B2 : la requête ouvrirait une autre trace.
    expect(parent('apres_sans_dans')).toBeUndefined();
    expect(parent('apres_dans')).toBe(geste.spanContext().spanId);
  });

  it('dans() rend la valeur de f, et le geste ne reste pas courant après', async () => {
    const observability = TestBed.inject(Observability);

    const valeur = await observability.avecSpan('geste.essai', async (geste) => {
      await Promise.resolve();
      return geste.dans(() => trace.getActiveSpan()?.spanContext().traceId);
    });

    expect(valeur).toBe(exportateur.getFinishedSpans()[0].spanContext().traceId);
    expect(trace.getActiveSpan()).toBeUndefined();
  });

  it('après un await, le contexte courant est perdu mais la corrélation reste celle du geste', async () => {
    const observability = TestBed.inject(Observability);

    const { courant, correlation } = await observability.avecSpan('geste.rendre', async (geste) => {
      await Promise.resolve();
      return { courant: trace.getActiveSpan(), correlation: geste.correlation };
    });

    //  C'est pourquoi le journal ne lit pas le contexte : il n'y trouverait rien ici.
    expect(courant).toBeUndefined();
    const ids = exportateur.getFinishedSpans()[0].spanContext();
    expect(correlation).toEqual({ trace_id: ids.traceId, span_id: ids.spanId });
  });
});

/**
 * Sans fournisseur de traces (étape B4) : l'API rend un span non enregistré, dont
 * les identifiants sont nuls. On n'en recopie aucun dans le journal.
 */
describe('Observability, sans fournisseur', () => {
  it('la corrélation est vide : aucun identifiant nul n est écrit', async () => {
    const observability = TestBed.inject(Observability);

    const correlation = await observability.avecSpan('geste.louer', async (geste) => geste.correlation);

    expect(correlation).toEqual({});
  });
});
