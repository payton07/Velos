package hai913i.tp3.parc.service;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import hai913i.tp3.parc.depot.ParcDepot;
import hai913i.tp3.parc.domaine.EtatVelo;
import hai913i.tp3.parc.domaine.Station;
import hai913i.tp3.parc.domaine.Velo;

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
 */
@Service
public class ServiceParc {

    private static final Logger JOURNAL = LoggerFactory.getLogger(ServiceParc.class);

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

    ServiceParc(ParcDepot depot, @Value("${parc.consolidation-ms:500}") int consolidationMs) {
        this.depot = depot;
        this.consolidationMs = consolidationMs;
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
     * @throws StationIntrouvable le code ne correspond à aucune station
     */
    public int indiceRotation(String code) {
        Station station = station(code);
        List<Velo> velos = depot.velosDe(station.code());
        attendre(consolidationMs);
        if (velos.isEmpty()) {
            return 0;
        }
        long retirables = velos.stream().filter(v -> v.etat() == EtatVelo.DISPONIBLE).count();
        return (int) Math.round(100.0 * retirables / velos.size());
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
     */
    private static <E extends RuntimeException> E refus(String station, String operation,
                                                        String motif, E faute) {
        JOURNAL.atWarn().setMessage("parc.mouvement_refuse")
                .addKeyValue("parc.station", station)
                .addKeyValue("parc.operation", operation)
                .addKeyValue("parc.motif", motif)
                .log();
        return faute;
    }
}
