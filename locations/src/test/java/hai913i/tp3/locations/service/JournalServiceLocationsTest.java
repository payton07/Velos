package hai913i.tp3.locations.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.net.ConnectException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.slf4j.event.KeyValuePair;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import hai913i.tp3.locations.depot.LocationDepot;
import hai913i.tp3.locations.domaine.EtatLocation;
import hai913i.tp3.locations.domaine.Location;
import hai913i.tp3.locations.parc.MouvementDistant;
import hai913i.tp3.locations.parc.MouvementRefuse;
import hai913i.tp3.locations.parc.ParcDistant;
import hai913i.tp3.locations.parc.ParcIndisponible;
import hai913i.tp3.locations.parc.ParcInjoignable;
import hai913i.tp3.locations.parc.ParcReponseAnormale;
import hai913i.tp3.locations.parc.StationDistante;
import hai913i.tp3.locations.parc.StationInconnue;
import io.opentelemetry.api.OpenTelemetry;

/**
 * Les journaux du service des locations (étape A2, grille A1).
 *
 * <p>Sans Spring, sans base et sans réseau : on capture les événements du
 * journaliseur de {@link ServiceLocations} avec un {@link ListAppender}, et on vérifie
 * leur nom, leur niveau et leurs champs typés. Le parc est un double dont on choisit
 * la faute qu'il lève.</p>
 */
class JournalServiceLocationsTest {

    private static final String COURRIEL = "camille.rey@etu.umontpellier.fr";
    private static final String MOT_DE_PASSE = "Zx9" + "!" + "Vole-Tandem";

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

    /** Registre en mémoire, qui attribue les mêmes références que le vrai. */
    private static final class DepotMemoire implements LocationDepot {
        private final List<Location> locations = new ArrayList<>();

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
    private final ServiceLocations service = new ServiceLocations(new DepotMemoire(), parc,
            new Abonnes(), Clock.fixed(Instant.parse("2026-11-04T09:00:00Z"), ZoneOffset.UTC),
            OpenTelemetry.noop().getTracer("test"));

    private final Logger journaliseur = (Logger) LoggerFactory.getLogger(ServiceLocations.class);
    private final ListAppender<ILoggingEvent> capture = new ListAppender<>();
    private Level niveauAvant;

    @BeforeEach
    void brancher() {
        niveauAvant = journaliseur.getLevel();
        journaliseur.setLevel(Level.INFO);
        capture.start();
        journaliseur.addAppender(capture);
    }

    @AfterEach
    void debrancher() {
        journaliseur.detachAppender(capture);
        journaliseur.setLevel(niveauAvant);
    }

    /** Les champs d'un événement, clé → valeur (avec leur type d'origine). */
    private static Map<String, Object> champs(ILoggingEvent e) {
        List<KeyValuePair> paires = e.getKeyValuePairs() == null ? List.of() : e.getKeyValuePairs();
        return paires.stream().collect(Collectors.toMap(p -> p.key, p -> p.value));
    }

    private ILoggingEvent seulEvenement() {
        assertThat(capture.list).hasSize(1);
        return capture.list.get(0);
    }

    @Test
    void une_ouverture_produit_un_seul_evenement_location_ouverte_type() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.INFO);
        assertThat(e.getMessage()).isEqualTo("location.ouverte");
        assertThat(champs(e)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "location.reference", "L-0001",
                "location.station_depart", "ST-COMEDIE"));
    }

    @Test
    void une_restitution_produit_location_cloturee_avec_duree_et_montant_types() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        capture.list.clear();

        service.restituer("L-0001", "ST-ARCEAUX");

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.INFO);
        assertThat(e.getMessage()).isEqualTo("location.cloturee");
        Map<String, Object> c = champs(e);
        assertThat(c).containsEntry("location.reference", "L-0001")
                .containsEntry("location.station_depart", "ST-COMEDIE")
                .containsEntry("location.station_arrivee", "ST-ARCEAUX")
                .containsEntry("location.duree_minutes", 1)
                .containsEntry("location.montant", new BigDecimal("1.05"));
    }

    @Test
    void un_abonne_refuse_produit_un_warn_a_l_etape_abonne() {
        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, "faux"))
                .isInstanceOf(AbonneRefuse.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.WARN);
        assertThat(e.getMessage()).isEqualTo("location.echec");
        assertThat(champs(e)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "location.operation", "ouverture",
                "location.etape", "abonne",
                "location.motif", "abonne_refuse",
                "location.service_en_cause", "locations"));
        //  Étape A3 : personne n'a encore vérifié la station, on ne l'écrit pas.
        assertThat(champs(e)).doesNotContainKey("location.station");
        assertThat(e.getThrowableProxy()).isNull();
    }

    @Test
    void un_refus_du_parc_produit_un_warn_a_l_etape_retrait_cause_par_le_parc() {
        parc.retrait = () -> {
            throw new MouvementRefuse("aucun vélo disponible à la station ST-GARE");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-GARE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(MouvementRefuse.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.WARN);
        assertThat(champs(e)).containsEntry("location.etape", "retrait_parc")
                .containsEntry("location.motif", "mouvement_refuse")
                .containsEntry("location.service_en_cause", "parc")
                //  Le parc a trouvé la station avant de refuser : on écrit son code.
                .containsEntry("location.station", "ST-GARE");
    }

    @Test
    void une_station_hors_service_reste_un_refus_en_warn() {
        parc.retrait = () -> {
            throw new ParcIndisponible("station hors service : ST-PEYROU");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-PEYROU", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(ParcIndisponible.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.WARN);
        assertThat(champs(e)).containsEntry("location.motif", "parc_indisponible")
                .containsEntry("location.station", "ST-PEYROU");
    }

    @Test
    void une_station_inconnue_du_parc_produit_un_warn() {
        parc.retrait = () -> {
            throw new StationInconnue("ST-AILLEURS");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-AILLEURS", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(StationInconnue.class);

        assertThat(champs(seulEvenement())).containsEntry("location.motif", "station_inconnue")
                .containsEntry("location.station", "inconnue");
    }

    @Test
    void un_parc_injoignable_produit_un_error_avec_l_exception() {
        parc.retrait = () -> {
            throw new ParcInjoignable("service du parc injoignable : http://localhost:8081",
                    new ConnectException());
        };

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(ParcInjoignable.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.ERROR);
        assertThat(champs(e)).containsEntry("location.motif", "parc_injoignable")
                .containsEntry("location.service_en_cause", "parc")
                .doesNotContainKey("location.station");
        assertThat(e.getThrowableProxy()).isNotNull();
        assertThat(e.getThrowableProxy().getClassName()).isEqualTo(ParcInjoignable.class.getName());
    }

    @Test
    void une_reponse_anormale_du_parc_produit_un_error_avec_l_exception() {
        parc.retrait = () -> {
            throw new ParcReponseAnormale("le service du parc a répondu 500 : erreur");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(ParcReponseAnormale.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.ERROR);
        assertThat(champs(e)).containsEntry("location.motif", "parc_reponse_anormale");
        assertThat(e.getThrowableProxy()).isNotNull();
    }

    @Test
    void restituer_deux_fois_produit_un_warn_a_l_etape_registre() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        service.restituer("L-0001", "ST-ARCEAUX");
        capture.list.clear();

        assertThatThrownBy(() -> service.restituer("L-0001", "ST-ARCEAUX"))
                .isInstanceOf(LocationDejaCloturee.class);

        ILoggingEvent e = seulEvenement();
        assertThat(e.getLevel()).isEqualTo(Level.WARN);
        assertThat(champs(e)).containsEntry("location.operation", "restitution")
                .containsEntry("location.etape", "registre")
                .containsEntry("location.motif", "deja_cloturee")
                .containsEntry("location.service_en_cause", "locations");
    }

    @Test
    void restituer_une_reference_inconnue_produit_un_warn() {
        assertThatThrownBy(() -> service.restituer("L-9999", "ST-ARCEAUX"))
                .isInstanceOf(LocationIntrouvable.class);

        assertThat(champs(seulEvenement())).containsEntry("location.motif", "location_introuvable")
                .doesNotContainKey("location.station");
    }

    @Test
    void un_refus_du_parc_au_depot_est_attribue_a_l_etape_depot() {
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        capture.list.clear();
        parc.depot = () -> {
            throw new MouvementRefuse("toutes les bornes de ST-ARCEAUX sont occupées");
        };

        assertThatThrownBy(() -> service.restituer("L-0001", "ST-ARCEAUX"))
                .isInstanceOf(MouvementRefuse.class);

        assertThat(champs(seulEvenement())).containsEntry("location.etape", "depot_parc")
                .containsEntry("location.service_en_cause", "parc");
    }

    @Test
    void une_faute_inattendue_est_relancee_sans_etre_journalisee() {
        parc.retrait = () -> {
            throw new IllegalStateException("panne imprévue");
        };

        assertThatThrownBy(() -> service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(IllegalStateException.class);

        assertThat(capture.list).isEmpty();
    }

    @Test
    void un_code_de_station_saisi_n_est_jamais_recopie_dans_le_journal() {
        //  Étape A3 : un code bien formé mais inventé (ici, un mot de passe en
        //  majuscules) ne sort ni à l'étape abonne, ni quand le parc ne le connaît pas.
        String saisi = "ST-ZXVOLETANDEM";
        assertThatThrownBy(() -> service.ouvrir(saisi, COURRIEL, "faux"))
                .isInstanceOf(AbonneRefuse.class);
        parc.retrait = () -> {
            throw new StationInconnue(saisi);
        };
        assertThatThrownBy(() -> service.ouvrir(saisi, COURRIEL, MOT_DE_PASSE))
                .isInstanceOf(StationInconnue.class);

        assertThat(capture.list).hasSize(2);
        assertThat(champs(capture.list.get(0))).doesNotContainKey("location.station");
        assertThat(champs(capture.list.get(1))).containsEntry("location.station", "inconnue");
        assertThat(capture.list).allSatisfy(e -> assertThat(champs(e).values().toString())
                .doesNotContain("ZXVOLETANDEM"));
    }

    @Test
    void aucun_evenement_ne_contient_l_adresse_ni_le_mot_de_passe() {
        //  On rejoue tous les chemins : succès, refus de l'abonné, panne du parc.
        service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        service.restituer("L-0001", "ST-ARCEAUX");
        try {
            service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE + "x");
        } catch (AbonneRefuse attendue) {
            //  on ne regarde que le journal
        }
        parc.retrait = () -> {
            throw new ParcInjoignable("service du parc injoignable", new ConnectException());
        };
        try {
            service.ouvrir("ST-COMEDIE", COURRIEL, MOT_DE_PASSE);
        } catch (ParcInjoignable attendue) {
            //  on ne regarde que le journal
        }

        assertThat(capture.list).hasSize(4);
        for (ILoggingEvent e : capture.list) {
            String tout = e.getFormattedMessage() + " " + champs(e)
                    + (e.getThrowableProxy() == null ? "" : " " + e.getThrowableProxy().getMessage());
            assertThat(tout).doesNotContain(COURRIEL)
                    .doesNotContain("Zx9!Vole")
                    .doesNotContain("umontpellier")
                    .doesNotContain("motDePasse");
        }
    }
}
