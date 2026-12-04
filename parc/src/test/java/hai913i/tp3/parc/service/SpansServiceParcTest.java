package hai913i.tp3.parc.service;

import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.assertThat;
import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.slf4j.LoggerFactory;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.AppenderBase;
import hai913i.tp3.parc.depot.ParcDepot;
import hai913i.tp3.parc.domaine.EtatVelo;
import hai913i.tp3.parc.domaine.Station;
import hai913i.tp3.parc.domaine.Velo;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;
import io.opentelemetry.sdk.testing.junit5.OpenTelemetryExtension;
import io.opentelemetry.sdk.trace.data.EventData;
import io.opentelemetry.sdk.trace.data.SpanData;

/**
 * Les spans du parc (étape B2, grille A1, lignes 1 et 5).
 *
 * <p>Sans Spring et sans base : {@link ServiceParc} est construit à la main sur un
 * dépôt en mémoire, avec une consolidation ramenée à zéro milliseconde. Le traceur
 * vient d'un SDK de test qui garde les spans en mémoire.</p>
 */
class SpansServiceParcTest {

    @RegisterExtension
    static final OpenTelemetryExtension OTEL = OpenTelemetryExtension.create();

    private static final AttributeKey<String> STATION = AttributeKey.stringKey("parc.station");
    private static final AttributeKey<Long> VELOS_CONSOLIDES =
            AttributeKey.longKey("parc.velos_consolides");

    /** Trois stations : ST-ARCEAUX (3 vélos dont 2 retirables), ST-GARE (aucun), ST-PEYROU (hors service). */
    private static final class DepotMemoire implements ParcDepot {
        private final List<Station> stations = List.of(
                new Station("ST-ARCEAUX", "Arceaux", 10, false),
                new Station("ST-GARE", "Gare", 8, false),
                new Station("ST-PEYROU", "Peyrou", 8, true));
        private final List<Velo> velos = List.of(
                new Velo("V-0001", "ST-ARCEAUX", EtatVelo.DISPONIBLE),
                new Velo("V-0002", "ST-ARCEAUX", EtatVelo.DISPONIBLE),
                new Velo("V-0003", "ST-ARCEAUX", EtatVelo.MAINTENANCE));

        @Override
        public List<Station> stations() {
            return stations;
        }

        @Override
        public Optional<Station> parCode(String code) {
            return stations.stream().filter(s -> s.code().equals(code)).findFirst();
        }

        @Override
        public List<Velo> velosDe(String code) {
            return velos.stream().filter(v -> code.equals(v.codeStation())).toList();
        }

        @Override
        public int disponibles(String code) {
            return (int) velosDe(code).stream().filter(v -> v.etat() == EtatVelo.DISPONIBLE).count();
        }

        @Override
        public int presents(String code) {
            return velosDe(code).size();
        }

        @Override
        public Optional<Velo> premierDisponible(String code) {
            return velosDe(code).stream().filter(v -> v.etat() == EtatVelo.DISPONIBLE).findFirst();
        }

        @Override
        public Optional<Velo> velo(String identifiant) {
            return velos.stream().filter(v -> v.identifiant().equals(identifiant)).findFirst();
        }

        @Override
        public void retirer(String identifiant) {
            //  sans effet : les tests ne relisent pas le dépôt
        }

        @Override
        public void deposer(String identifiant, String code) {
            //  sans effet : les tests ne relisent pas le dépôt
        }

        @Override
        public int totalVelos() {
            return velos.size();
        }
    }

    private final Tracer tracer = OTEL.getOpenTelemetry().getTracer("test");
    private final ServiceParc service = new ServiceParc(new DepotMemoire(), 0, tracer,
            OpenTelemetry.noop().getMeter("test"));

    private static SpanData seulSpan() {
        assertThat(OTEL.getSpans()).hasSize(1);
        return OTEL.getSpans().get(0);
    }

    @Test
    void la_consolidation_produit_un_span_avec_station_velos_et_evenement_de_lecture() {
        int indice = service.indiceRotation("ST-ARCEAUX");

        assertThat(indice).isEqualTo(67);
        SpanData span = seulSpan();
        assertThat(span).hasName("parc.consolidation_indice")
                .hasAttributes(Attributes.of(STATION, "ST-ARCEAUX", VELOS_CONSOLIDES, 3L));
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.UNSET);
        assertThat(span.getEvents()).hasSize(1);
        EventData lus = span.getEvents().get(0);
        assertThat(lus.getName()).isEqualTo("parc.velos_lus");
        assertThat(lus.getAttributes().get(VELOS_CONSOLIDES)).isEqualTo(3L);
    }

    @Test
    void la_consolidation_est_rattachee_au_span_courant() {
        Span requete = tracer.spanBuilder("GET /stations/{code}/indice-rotation").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            service.indiceRotation("ST-GARE");
        } finally {
            requete.end();
        }

        SpanData consolidation = OTEL.getSpans().stream()
                .filter(s -> s.getName().equals("parc.consolidation_indice")).findFirst().orElseThrow();
        assertThat(consolidation)
                .hasTraceId(requete.getSpanContext().getTraceId())
                .hasParentSpanId(requete.getSpanContext().getSpanId())
                .hasAttributes(Attributes.of(STATION, "ST-GARE", VELOS_CONSOLIDES, 0L));
    }

    @Test
    void une_station_introuvable_met_le_span_en_error_sans_recopier_le_code() {
        String saisi = "ST-ZXVOLETANDEM";

        assertThatThrownBy(() -> service.indiceRotation(saisi)).isInstanceOf(StationIntrouvable.class);

        SpanData span = seulSpan();
        assertThat(span).hasName("parc.consolidation_indice")
                .hasAttributes(Attributes.of(STATION, "inconnue"));
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getStatus().getDescription()).isEqualTo("station_introuvable");
        //  Pas de recordException : le message de la faute contient le code saisi.
        assertThat(span.getEvents()).isEmpty();
        assertThat(span.getAttributes().asMap().toString()).doesNotContain("ZXVOLETANDEM");
    }

    @Test
    void un_refus_ajoute_l_evenement_au_span_courant_sans_toucher_a_son_statut() {
        Span requete = tracer.spanBuilder("POST /stations/{code}/retrait").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            assertThatThrownBy(() -> service.retirer("ST-GARE")).isInstanceOf(MouvementImpossible.class);
        } finally {
            requete.end();
        }

        //  Aucun span en plus : l'événement va sur celui de la requête.
        SpanData span = seulSpan();
        assertThat(span).hasName("POST /stations/{code}/retrait");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.UNSET);
        assertThat(span.getEvents()).hasSize(1);
        EventData refus = span.getEvents().get(0);
        assertThat(refus.getName()).isEqualTo("parc.mouvement_refuse");
        assertThat(refus.getAttributes()).isEqualTo(Attributes.of(
                STATION, "ST-GARE",
                AttributeKey.stringKey("parc.operation"), "retrait",
                AttributeKey.stringKey("parc.motif"), "aucun_velo"));
    }

    @Test
    void la_ligne_parc_mouvement_refuse_est_ecrite_pendant_que_le_span_de_la_requete_est_courant() {
        //  Étape B4 : l'agent recopie dans le MDC le span courant au moment de
        //  l'écriture. Le refus n'a pas de span à lui : sa ligne doit donc porter
        //  le SpanId du SERVER de l'agent, celui qui reçoit aussi l'événement.
        List<String> ecrits = new ArrayList<>();
        Logger journaliseur = (Logger) LoggerFactory.getLogger(ServiceParc.class);
        AppenderBase<ILoggingEvent> releve = new AppenderBase<>() {
            @Override
            protected void append(ILoggingEvent e) {
                ecrits.add(e.getMessage() + " " + Span.current().getSpanContext().getSpanId());
            }
        };
        Level niveauAvant = journaliseur.getLevel();
        journaliseur.setLevel(Level.INFO);
        releve.start();
        journaliseur.addAppender(releve);
        Span requete = tracer.spanBuilder("POST /stations/{code}/retrait").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            assertThatThrownBy(() -> service.retirer("ST-GARE")).isInstanceOf(MouvementImpossible.class);
        } finally {
            requete.end();
            journaliseur.detachAppender(releve);
            journaliseur.setLevel(niveauAvant);
        }

        assertThat(ecrits).containsExactly("parc.mouvement_refuse " + requete.getSpanContext().getSpanId());
        assertThat(seulSpan().getEvents()).extracting(EventData::getName).containsExactly("parc.mouvement_refuse");
    }

    @Test
    void un_refus_a_une_station_inconnue_ecrit_inconnue_dans_l_evenement() {
        String saisi = "ST-ZXVOLETANDEM";
        Span requete = tracer.spanBuilder("POST /stations/{code}/depot").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            assertThatThrownBy(() -> service.deposer(saisi, "V-0001"))
                    .isInstanceOf(StationIntrouvable.class);
        } finally {
            requete.end();
        }

        EventData refus = seulSpan().getEvents().get(0);
        assertThat(refus.getAttributes().get(STATION)).isEqualTo("inconnue");
        assertThat(refus.getAttributes().get(AttributeKey.stringKey("parc.motif")))
                .isEqualTo("station_introuvable");
        assertThat(refus.getAttributes().asMap().toString()).doesNotContain("ZXVOLETANDEM");
    }

    @Test
    void un_mouvement_reussi_n_ajoute_aucun_evenement() {
        Span requete = tracer.spanBuilder("POST /stations/{code}/retrait").startSpan();
        try (Scope portee = requete.makeCurrent()) {
            service.retirer("ST-ARCEAUX");
        } finally {
            requete.end();
        }

        assertThat(seulSpan().getEvents()).isEmpty();
    }

    @Test
    void la_lecture_initiale_de_la_jauge_forme_un_seul_span() {
        //  Bonus D3 : les lectures en base du démarrage se rangent sous un seul span,
        //  et un second appel ne relit rien.
        service.publierDisponibilitesInitiales();
        service.publierDisponibilitesInitiales();

        assertThat(seulSpan()).hasName("parc.disponibilites_initiales")
                .hasAttributes(Attributes.of(AttributeKey.longKey("parc.stations_lues"), 3L));
    }

    @Test
    void sans_span_courant_un_refus_ne_produit_aucun_span() {
        //  Sans agent, le span courant est invalide : l'événement est ignoré.
        assertThatThrownBy(() -> service.retirer("ST-PEYROU")).isInstanceOf(StationIndisponible.class);

        assertThat(OTEL.getSpans()).isEmpty();
    }
}
