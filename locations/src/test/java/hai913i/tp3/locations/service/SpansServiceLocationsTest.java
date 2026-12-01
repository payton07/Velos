package hai913i.tp3.locations.service;

import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.assertThat;
import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.assertThatThrownBy;
import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.equalTo;

import java.math.BigDecimal;
import java.net.ConnectException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.function.Supplier;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.AppenderBase;
import hai913i.tp3.locations.depot.LocationDepot;
import hai913i.tp3.locations.domaine.EtatLocation;
import hai913i.tp3.locations.domaine.Location;
import hai913i.tp3.locations.parc.MouvementDistant;
import hai913i.tp3.locations.parc.MouvementRefuse;
import hai913i.tp3.locations.parc.ParcDistant;
import hai913i.tp3.locations.parc.ParcInjoignable;
import hai913i.tp3.locations.parc.StationDistante;
import hai913i.tp3.locations.parc.StationInconnue;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;
import io.opentelemetry.sdk.testing.junit5.OpenTelemetryExtension;
import io.opentelemetry.sdk.trace.data.SpanData;
import io.opentelemetry.sdk.trace.data.StatusData;

/**
 * Les spans du service des locations (étape B2, grille A1, lignes 4, 6 et 7).
 *
 * <p>Sans Spring, sans base, sans réseau et sans agent : le traceur vient d'un SDK
 * de test qui garde les spans en mémoire. On vérifie leur nom, leurs attributs, leur
 * statut et leur parent. Le parc et le registre sont des doubles dont on choisit la
 * faute, comme dans {@link JournalServiceLocationsTest}.</p>
 *
 * <p>{@code abonne.verification} n'apparaît pas ici : c'est l'agent qui lit
 * l'annotation {@code @WithSpan}, on le vérifie donc de bout en bout, dans Jaeger.</p>
 */
class SpansServiceLocationsTest {

    @RegisterExtension
    static final OpenTelemetryExtension OTEL = OpenTelemetryExtension.create();

    private static final String COURRIEL = "camille.rey@etu.umontpellier.fr";
    private static final String MOT_DE_PASSE = "Zx9" + "!" + "Vole-Tandem";

    private static final AttributeKey<String> REFERENCE = AttributeKey.stringKey("location.reference");
    private static final AttributeKey<String> STATION = AttributeKey.stringKey("location.station");
    private static final AttributeKey<String> MOTIF = AttributeKey.stringKey("location.motif");

    /** Un parc dont on règle la réponse au retrait et au dépôt. */
    private static final class ParcDouble implements ParcDistant {
        Supplier<MouvementDistant> retrait = () -> new MouvementDistant("ST-COMEDIE", "V-0006", 6);
        Supplier<MouvementDistant> depot = () -> new MouvementDistant("ST-ARCEAUX", "V-0006", 5);

        @Override
        public List<StationDistante> stations() {
            return List.of();
        }

        @Override
        public MouvementDistant retirer(String codeStation) {
            return retrait.get();
        }

        @Override
        public MouvementDistant deposer(String codeStation, String identifiantVelo) {
            return depot.get();
        }

        @Override
        public int indiceRotation(String codeStation) {
            return 100;
        }
    }

    /** Registre en mémoire, qui attribue les mêmes références que le vrai, et peut tomber en panne. */
    private static final class DepotMemoire implements LocationDepot {
        private final List<Location> locations = new ArrayList<>();
        boolean enPanne;

        @Override
        public List<Location> toutes() {
            return List.copyOf(locations);
        }

        @Override
        public Optional<Location> parReference(String reference) {
            return locations.stream().filter(l -> l.reference().equals(reference)).findFirst();
        }

        @Override
        public int comptePourDepart(String codeDepart) {
            return 0;
        }

        @Override
        public Location ouvrir(String identifiantVelo, String codeDepart, Instant debut,
                               String domaineAbonne) {
            if (enPanne) {
                throw new IllegalStateException("base indisponible");
            }
            Location l = new Location(String.format("L-%04d", locations.size() + 1),
                    identifiantVelo, codeDepart, null, debut, null, 0, null, domaineAbonne,
                    EtatLocation.EN_COURS);
            locations.add(l);
            return l;
        }

        @Override
        public Location cloturer(String reference, String codeArrivee, Instant fin,
                                 int dureeMinutes, BigDecimal montant) {
            Location a = parReference(reference).orElseThrow();
            Location c = new Location(a.reference(), a.identifiantVelo(), a.codeDepart(),
                    codeArrivee, a.debut(), fin, dureeMinutes, montant, a.domaineAbonne(),
                    EtatLocation.CLOTUREE);
            locations.replaceAll(l -> l.reference().equals(reference) ? c : l);
            return c;
        }
    }

    private final ParcDouble parc = new ParcDouble();
    private final DepotMemoire depot = new DepotMemoire();
    private final Tracer tracer = OTEL.getOpenTelemetry().getTracer("test");
    private final ServiceLocations service = new ServiceLocations(depot, parc, new Abonnes(),
            Clock.fixed(Instant.parse("2026-11-04T09:00:00Z"), ZoneOffset.UTC), tracer);

    /** Le seul span de ce nom parmi ceux qu'on a terminés. */
    private static SpanData seulSpan(String nom) {
        List<SpanData> trouves = OTEL.getSpans().stream().filter(s -> s.getName().equals(nom)).toList();
        assertThat(trouves).hasSize(1);
        return trouves.get(0);
    }

    /** Ouvre puis restitue L-0001, et oublie les spans produits jusque-là. */
    private void ouvrirEtRestituer() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        service.restituer("L-0001", "ST-ARCEAUX");
        OTEL.clearSpans();
    }

    @Test
    void une_ouverture_produit_un_span_rattache_au_span_courant_avec_reference_et_depart() {
        //  On rend courant un span de test : il joue le rôle du SERVER de l'agent.
        Span requete = tracer.spanBuilder("POST /locations").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        } finally {
            requete.end();
        }

        SpanData ouverture = seulSpan("location.ouverture");
        assertThat(ouverture)
                .hasTraceId(requete.getSpanContext().getTraceId())
                .hasParentSpanId(requete.getSpanContext().getSpanId())
                .hasStatus(StatusData.unset())
                .hasAttributesSatisfyingExactly(
                        equalTo(REFERENCE, "L-0001"),
                        equalTo(AttributeKey.stringKey("location.station_depart"), "ST-COMEDIE"));
    }

    @Test
    void un_refus_du_parc_met_l_ouverture_en_error_mouvement_refuse_avec_la_station() {
        parc.retrait = () -> {
            throw new MouvementRefuse("aucun vélo disponible à la station ST-GARE");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-GARE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(MouvementRefuse.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("mouvement_refuse");
        assertThat(span.getAttributes().asMap()).hasSize(4);
        assertThat(span.getAttributes().get(STATION)).isEqualTo("ST-GARE");
        assertThat(span.getAttributes().get(MOTIF)).isEqualTo("mouvement_refuse");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.etape")))
                .isEqualTo("retrait_parc");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.service_en_cause")))
                .isEqualTo("parc");
        //  Rien n'a été enregistré : la référence n'existe pas encore.
        assertThat(span.getAttributes().get(REFERENCE)).isNull();
    }

    @Test
    void un_abonne_refuse_met_l_ouverture_en_error_sans_station_ni_identifiants() {
        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, "faux"))
                .isInstanceOf(AbonneRefuse.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("abonne_refuse");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.etape")))
                .isEqualTo("abonne");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.service_en_cause")))
                .isEqualTo("locations");
        //  Étape A3 : personne n'a encore vérifié la station, on ne l'écrit pas.
        assertThat(span.getAttributes().get(STATION)).isNull();
        String tout = span.getAttributes().asMap().toString() + " " + span.getStatus().getDescription();
        assertThat(tout).doesNotContain(COURRIEL)
                .doesNotContain("umontpellier")
                .doesNotContain("Zx9")
                .doesNotContain("faux");
    }

    @Test
    void une_station_inconnue_du_parc_s_ecrit_inconnue_sur_le_span() {
        String saisi = "ST-ZXVOLETANDEM";
        parc.retrait = () -> {
            throw new StationInconnue(saisi);
        };

        assertThatThrownBy(() -> service.ouvrir(saisi, COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(StationInconnue.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getDescription()).isEqualTo("station_inconnue");
        assertThat(span.getAttributes().get(STATION)).isEqualTo("inconnue");
        assertThat(span.getAttributes().asMap().toString()).doesNotContain("ZXVOLETANDEM");
    }

    @Test
    void un_parc_injoignable_met_l_ouverture_en_error_sans_station() {
        parc.retrait = () -> {
            throw new ParcInjoignable("service du parc injoignable : http://localhost:8081",
                    new ConnectException());
        };

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(ParcInjoignable.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("parc_injoignable");
        assertThat(span.getAttributes().get(MOTIF)).isEqualTo("parc_injoignable");
        assertThat(span.getAttributes().get(STATION)).isNull();
    }

    @Test
    void une_restitution_porte_arrivee_duree_et_montant() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        OTEL.clearSpans();

        service.restituer("L-0001", "ST-ARCEAUX");

        SpanData span = seulSpan("location.restitution");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.UNSET);
        assertThat(span.getAttributes().get(REFERENCE)).isEqualTo("L-0001");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.station_depart")))
                .isEqualTo("ST-COMEDIE");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.station_arrivee")))
                .isEqualTo("ST-ARCEAUX");
        //  Horloge figée : la durée est arrondie à la minute commencée, donc 1 min, 1,05 €.
        assertThat(span.getAttributes().get(AttributeKey.longKey("location.duree_minutes")))
                .isEqualTo(1L);
        assertThat(span.getAttributes().get(AttributeKey.doubleKey("location.montant")))
                .isEqualTo(1.05);
        assertThat(span.getAttributes().get(MOTIF)).isNull();
    }

    @Test
    void une_location_deja_cloturee_met_la_restitution_en_error_avec_la_reference() {
        ouvrirEtRestituer();

        assertThatThrownBy(() -> service.restituer("L-0001", "ST-ARCEAUX"))
                .isInstanceOf(LocationDejaCloturee.class);

        SpanData span = seulSpan("location.restitution");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("deja_cloturee");
        assertThat(span.getAttributes().get(AttributeKey.stringKey("location.etape")))
                .isEqualTo("registre");
        //  La location a été trouvée : sa référence est une valeur du registre.
        assertThat(span.getAttributes().get(REFERENCE)).isEqualTo("L-0001");
        //  Pas de nouvelle clôture : ni durée ni montant.
        assertThat(span.getAttributes().get(AttributeKey.doubleKey("location.montant"))).isNull();
    }

    @Test
    void une_location_introuvable_ne_recopie_pas_la_reference_saisie() {
        assertThatThrownBy(() -> service.restituer("L-9999", "ST-ARCEAUX"))
                .isInstanceOf(LocationIntrouvable.class);

        SpanData span = seulSpan("location.restitution");
        assertThat(span.getStatus().getDescription()).isEqualTo("location_introuvable");
        assertThat(span.getAttributes().get(REFERENCE)).isNull();
        assertThat(span.getAttributes().get(STATION)).isNull();
        assertThat(span.getAttributes().asMap().toString()).doesNotContain("L-9999");
    }

    @Test
    void une_faute_inattendue_du_parc_met_le_span_en_error_inattendu_sans_attribut() {
        parc.retrait = () -> {
            throw new IllegalStateException("panne imprévue");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(IllegalStateException.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("inattendu");
        assertThat(span.getAttributes().asMap()).isEmpty();
    }

    @Test
    void une_panne_du_registre_a_l_ouverture_met_le_span_en_error_inattendu() {
        depot.enPanne = true;

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(IllegalStateException.class);

        SpanData span = seulSpan("location.ouverture");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("inattendu");
        assertThat(span.getAttributes().asMap()).isEmpty();
    }

    @Test
    void aucun_span_n_enregistre_d_exception_ni_ne_contient_les_identifiants() {
        //  On rejoue les chemins : succès, refus de l'abonné, refus et panne du parc,
        //  double restitution, référence inconnue, faute inattendue.
        ouvrirEtRestituer();
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        service.restituer("L-0002", "ST-ARCEAUX");
        rattraper(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE + "x"));
        rattraper(() -> service.restituer("L-0001", "ST-ARCEAUX"));
        rattraper(() -> service.restituer("L-9999", "ST-ARCEAUX"));
        parc.retrait = () -> {
            throw new MouvementRefuse("aucun vélo disponible à la station ST-GARE");
        };
        rattraper(() -> service.ouvrir("ST-GARE", COURRIEL, MOT_DE_PASSE));
        parc.retrait = () -> {
            throw new ParcInjoignable("service du parc injoignable", new ConnectException());
        };
        rattraper(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE));
        parc.retrait = () -> {
            throw new IllegalStateException("panne imprévue");
        };
        rattraper(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE));

        assertThat(OTEL.getSpans()).hasSize(8);
        for (SpanData span : OTEL.getSpans()) {
            assertThat(span.getEvents()).as("événements de %s", span.getName())
                    .noneMatch(e -> e.getName().equals("exception"));
            String tout = span.getAttributes().asMap() + " " + span.getStatus().getDescription()
                    + " " + span.getEvents();
            assertThat(tout).doesNotContain(COURRIEL)
                    .doesNotContain("umontpellier")
                    .doesNotContain("Zx9")
                    .doesNotContain("motDePasse")
                    .doesNotContain("panne imprévue")
                    .doesNotContain("aucun vélo");
        }
    }

    /** Un événement du journal et le SpanId du span courant au moment où il est écrit. */
    private record Ecrit(String evenement, String spanId) {
    }

    @Test
    void chaque_evenement_du_journal_est_ecrit_pendant_que_son_span_est_courant() {
        //  Étape B4 : l'agent recopie dans le MDC le span courant au moment de
        //  l'écriture. On relève donc ce span-là, dans l'appendeur, et on vérifie
        //  que c'est le span manuel de l'opération, et non son parent.
        List<Ecrit> ecrits = new ArrayList<>();
        Logger journaliseur = (Logger) LoggerFactory.getLogger(ServiceLocations.class);
        AppenderBase<ILoggingEvent> releve = new AppenderBase<>() {
            @Override
            protected void append(ILoggingEvent e) {
                ecrits.add(new Ecrit(e.getMessage(), Span.current().getSpanContext().getSpanId()));
            }
        };
        Level niveauAvant = journaliseur.getLevel();
        journaliseur.setLevel(Level.INFO);
        releve.start();
        journaliseur.addAppender(releve);
        try {
            service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
            service.restituer("L-0001", "ST-ARCEAUX");
            parc.retrait = () -> {
                throw new MouvementRefuse("aucun vélo disponible à la station ST-GARE");
            };
            rattraper(() -> service.ouvrir("ST-GARE", COURRIEL, MOT_DE_PASSE));
        } finally {
            journaliseur.detachAppender(releve);
            journaliseur.setLevel(niveauAvant);
        }

        List<SpanData> ouvertures = OTEL.getSpans().stream()
                .filter(s -> s.getName().equals("location.ouverture")).toList();
        assertThat(ouvertures).hasSize(2);
        assertThat(ecrits).containsExactly(
                new Ecrit("location.ouverte", ouvertures.get(0).getSpanId()),
                new Ecrit("location.cloturee", seulSpan("location.restitution").getSpanId()),
                new Ecrit("location.echec", ouvertures.get(1).getSpanId()));
    }

    /** Lance l'appel et ignore la faute attendue : on ne regarde que les spans. */
    private static void rattraper(Runnable appel) {
        try {
            appel.run();
        } catch (RuntimeException attendue) {
            //  on ne regarde que les spans
        }
    }
}
