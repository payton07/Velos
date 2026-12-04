package hai913i.tp3.parc.service;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import hai913i.tp3.parc.depot.ParcDepot;
import hai913i.tp3.parc.domaine.EtatVelo;
import hai913i.tp3.parc.domaine.Station;
import hai913i.tp3.parc.domaine.Velo;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.common.Attributes;
import io.opentelemetry.api.metrics.LongUpDownCounter;
import io.opentelemetry.api.metrics.Meter;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;

/**
 * Les règles du parc.
 *
 * <p>Cette classe ignore qu'il existe un protocole HTTP.
 * Elle rend des objets du métier ou lève une faute du métier.
 * C'est la couche API qui décide du code de statut.</p>
 *
 * <p>Journalisation (grille A1, ligne 5) : c'est le parc qui décide de
 * refuser un retrait ou un dépôt. Chaque refus produit un seul événement
 * {@code parc.mouvement_refuse} en WARN, avec son motif précis, écrit là où la faute
 * est levée. {@link #station(String)} n'écrit rien : elle sert aussi à la lecture
 * d'une station et au rapport, où il n'y a aucun mouvement à refuser.</p>
 *
 * <p>Traces (étape B2, grille lignes 1 et 5) : un seul span explicite,
 * {@code parc.consolidation_indice}, autour de la consolidation que l'exploitation
 * trouve lente. Un refus de mouvement n'ouvre pas de span : le span SERVER de l'agent
 * est déjà exactement cette opération, on lui ajoute seulement l'événement
 * {@code parc.mouvement_refuse}.</p>
 *
 * <p>Métrique (bonus D3) : la jauge {@code parc.velos.disponibles} donne, station par
 * station, le nombre de vélos retirables. Elle part de ce que contient la base au
 * démarrage ({@link #publierDisponibilitesInitiales()}), puis chaque retrait réussi lui
 * retire un vélo et chaque dépôt réussi lui en rend un. Un refus ne la touche pas.
 * Sa seule dimension, {@code parc.station}, est un code lu en base : six valeurs.
 * Elle suit la base tant que les mouvements se suivent : deux retraits simultanés à la
 * même station peuvent obtenir le même vélo (lecture puis écriture, sans verrou, dans le
 * code fourni), et chacun compte alors -1. L'écart entre la jauge et la base révèle
 * justement ce défaut de concurrence, qu'on n'a pas corrigé ici.</p>
 */
@Service
public class ServiceParc {

    private static final Logger JOURNAL = LoggerFactory.getLogger(ServiceParc.class);

    private static final AttributeKey<String> STATION = AttributeKey.stringKey("parc.station");
    private static final AttributeKey<String> OPERATION = AttributeKey.stringKey("parc.operation");
    private static final AttributeKey<String> MOTIF = AttributeKey.stringKey("parc.motif");
    private static final AttributeKey<Long> VELOS_CONSOLIDES =
            AttributeKey.longKey("parc.velos_consolides");
    private static final AttributeKey<Long> STATIONS_LUES = AttributeKey.longKey("parc.stations_lues");

    /** Le nom de la jauge (bonus D3), celui que filtre le Collector. */
    static final String JAUGE = "parc.velos.disponibles";

    /**
     * Ce qu'on journalise à la place d'un code qu'aucune station ne porte.
     *
     * <p>Le code reçu vient de l'utilisateur (relayé par le service des locations) :
     * on n'écrit donc que des codes lus en base, ce qui borne {@code parc.station} à
     * six valeurs plus celle-ci, et ne laisse sortir aucun texte saisi.</p>
     */
    static final String STATION_INCONNUE = "inconnue";

    private final ParcDepot depot;
    private final int consolidationMs;
    private final Tracer tracer;
    private final LongUpDownCounter disponibles;
    private final AtomicBoolean disponibilitesPubliees = new AtomicBoolean(false);

    ServiceParc(ParcDepot depot, @Value("${parc.consolidation-ms:500}") int consolidationMs,
                Tracer tracer, Meter meter) {
        this.depot = depot;
        this.consolidationMs = consolidationMs;
        this.tracer = tracer;
        //  Un UpDownCounter et non une jauge observée : une jauge observée relirait la
        //  base à chaque export (six requêtes SQL toutes les 5 s, chacune avec son span).
        //  Ici, la base n'est lue qu'une fois, au démarrage.
        this.disponibles = meter.upDownCounterBuilder(JAUGE)
                .setUnit("{velo}")
                .setDescription("Vélos retirables à la station, à cet instant")
                .build();
    }

    /**
     * Donne à la jauge sa valeur de départ : les vélos retirables de chaque station,
     * lus en base.
     *
     * <p>Appelée une fois l'application prête (ConfigurationTelemetrie). Un second appel
     * ne fait rien : sinon la jauge compterait deux fois le parc de départ.</p>
     *
     * <p>La lecture se fait sous un seul span, {@code parc.disponibilites_initiales} :
     * les sept requêtes SQL qu'elle fait au démarrage forment une trace, et non sept.</p>
     */
    public void publierDisponibilitesInitiales() {
        if (!disponibilitesPubliees.compareAndSet(false, true)) {
            return;
        }
        Span span = tracer.spanBuilder("parc.disponibilites_initiales").startSpan();
        try (Scope portee = span.makeCurrent()) {
            List<Station> stations = depot.stations();
            for (Station station : stations) {
                disponibles.add(depot.disponibles(station.code()),
                                Attributes.of(STATION, station.code()));
            }
            span.setAttribute(STATIONS_LUES, (long) stations.size());
        } finally {
            span.end();
        }
    }

    public List<Station> stations() {
        return depot.stations();
    }

    public Station station(String code) {
        return depot.parCode(code).orElseThrow(() -> new StationIntrouvable(code));
    }

    public int disponibles(String code) {
        return depot.disponibles(code);
    }

    /**
     * Retire un vélo d'une station.
     *
     * @return le vélo retiré
     * @throws StationIntrouvable  le code ne correspond à aucune station
     * @throws StationIndisponible la station est hors service
     * @throws MouvementImpossible la station n'a plus aucun vélo disponible
     */
    public Velo retirer(String code) {
        Station station = depot.parCode(code).orElseThrow(() -> refus(
                STATION_INCONNUE, "retrait", "station_introuvable", new StationIntrouvable(code)));
        if (station.horsService()) {
            throw refus(station.code(), "retrait", "station_hors_service",
                        new StationIndisponible(code));
        }
        Velo velo = depot.premierDisponible(code)
                .orElseThrow(() -> refus(station.code(), "retrait", "aucun_velo", new MouvementImpossible(
                        "aucun vélo disponible à la station " + code)));
        depot.retirer(velo.identifiant());
        disponibles.add(-1, Attributes.of(STATION, station.code()));
        return new Velo(velo.identifiant(), null, EtatVelo.EN_COURSE);
    }

    /**
     * Dépose un vélo à une station.
     *
     * @return le vélo déposé
     * @throws StationIntrouvable  le code ne correspond à aucune station
     * @throws StationIndisponible la station est hors service
     * @throws MouvementImpossible le vélo est inconnu, il n'est pas en
     *                             course, ou toutes les bornes sont occupées
     */
    public Velo deposer(String code, String identifiant) {
        Station station = depot.parCode(code).orElseThrow(() -> refus(
                STATION_INCONNUE, "depot", "station_introuvable", new StationIntrouvable(code)));
        if (station.horsService()) {
            throw refus(station.code(), "depot", "station_hors_service",
                        new StationIndisponible(code));
        }
        Velo velo = depot.velo(identifiant)
                .orElseThrow(() -> refus(station.code(), "depot", "velo_inconnu",
                        new MouvementImpossible("vélo inconnu : " + identifiant)));
        if (velo.etat() != EtatVelo.EN_COURSE) {
            throw refus(station.code(), "depot", "velo_pas_en_course", new MouvementImpossible(
                    "le vélo " + identifiant + " n'est pas en course"));
        }
        if (depot.presents(code) >= station.capacite()) {
            throw refus(station.code(), "depot", "bornes_pleines", new MouvementImpossible(
                    "toutes les bornes de " + code + " sont occupées"));
        }
        depot.deposer(identifiant, code);
        disponibles.add(1, Attributes.of(STATION, station.code()));
        return new Velo(identifiant, code, EtatVelo.DISPONIBLE);
    }

    /**
     * Consolide l'indice de rotation d'une station.
     *
     * <p>L'indice vaut, en pour cent, la part des vélos rattachés à la
     * station qui sont réellement retirables.
     * La consolidation prend un temps <b>fixe et volontairement long</b>.
     * C'est l'opération que l'exploitation trouve lente.</p>
     *
     * <p>Span {@code parc.consolidation_indice} (Q1) : l'agent ne voit que la requête
     * HTTP et les deux lectures en base, quelques millisecondes sur plus de 500. Le
     * reste se passe dans notre code, qu'aucune bibliothèque instrumentée ne traverse.
     * L'événement {@code parc.velos_lus} marque la fin de la lecture : tout ce qui suit
     * dans le span est la consolidation elle-même.</p>
     *
     * <p>Le {@code catch} est à l'intérieur du bloc où le span est courant, et le span
     * se ferme dans le {@code finally} : ainsi, tout ce qu'on écrirait dans le
     * {@code catch} porterait encore l'identifiant du span.</p>
     *
     * @throws StationIntrouvable le code ne correspond à aucune station
     */
    public int indiceRotation(String code) {
        Span span = tracer.spanBuilder("parc.consolidation_indice").startSpan();
        try (Scope portee = span.makeCurrent()) {
            try {
                Station station = station(code);
                //  Le code lu en base, jamais celui reçu : six valeurs possibles.
                span.setAttribute(STATION, station.code());
                List<Velo> velos = depot.velosDe(station.code());
                span.setAttribute(VELOS_CONSOLIDES, (long) velos.size());
                span.addEvent("parc.velos_lus",
                              Attributes.of(VELOS_CONSOLIDES, (long) velos.size()));
                attendre(consolidationMs);
                if (velos.isEmpty()) {
                    return 0;
                }
                long retirables = velos.stream()
                        .filter(v -> v.etat() == EtatVelo.DISPONIBLE).count();
                return (int) Math.round(100.0 * retirables / velos.size());
            } catch (StationIntrouvable faute) {
                //  Pas de recordException : le message de la faute contient le code saisi.
                span.setAttribute(STATION, STATION_INCONNUE);
                span.setStatus(StatusCode.ERROR, "station_introuvable");
                throw faute;
            }
        } finally {
            span.end();
        }
    }

    private static void attendre(int millisecondes) {
        try {
            Thread.sleep(millisecondes);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    /**
     * Journalise un refus du parc, puis rend la faute pour qu'on la lève.
     *
     * <p>On n'écrit que des codes : le message de la faute peut contenir un
     * identifiant de vélo, qu'aucune question ne demande. La station est un code
     * lu en base, ou {@link #STATION_INCONNUE}.</p>
     *
     * <p>Les mêmes champs vont en événement {@code parc.mouvement_refuse} sur le span
     * courant, c'est-à-dire le span SERVER que l'agent a ouvert pour la requête : la
     * trace dit alors, à elle seule, pourquoi le parc a refusé. On ne touche pas au
     * statut de ce span, qui appartient à l'agent. Sans agent, le span courant est
     * invalide et l'événement est ignoré.</p>
     */
    private static <E extends RuntimeException> E refus(String station, String operation,
                                                        String motif, E faute) {
        JOURNAL.atWarn().setMessage("parc.mouvement_refuse")
                .addKeyValue("parc.station", station)
                .addKeyValue("parc.operation", operation)
                .addKeyValue("parc.motif", motif)
                .log();
        Span.current().addEvent("parc.mouvement_refuse",
                                Attributes.of(STATION, station, OPERATION, operation, MOTIF, motif));
        return faute;
    }
}
