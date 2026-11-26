package hai913i.tp3.parc.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.slf4j.event.KeyValuePair;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.annotation.Transactional;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

/**
 * Les journaux du parc (étape A2, grille A1, ligne 5).
 *
 * <p>Sur les données de départ : chaque refus de retrait ou de dépôt produit un
 * seul {@code parc.mouvement_refuse} en WARN, avec son motif ; un mouvement réussi
 * et une simple lecture n'écrivent rien.</p>
 *
 * <p>Étape A3 : {@code parc.station} ne recopie jamais le code reçu. C'est un code lu
 * en base, ou « inconnue ».</p>
 */
@SpringBootTest
@TestPropertySource(properties = "parc.consolidation-ms=0")
@Transactional
class JournalServiceParcTest {

    @Autowired
    private ServiceParc service;

    private final Logger journaliseur = (Logger) LoggerFactory.getLogger(ServiceParc.class);
    private final ListAppender<ILoggingEvent> capture = new ListAppender<>();

    @BeforeEach
    void brancher() {
        capture.start();
        journaliseur.addAppender(capture);
    }

    @AfterEach
    void debrancher() {
        journaliseur.detachAppender(capture);
    }

    private static Map<String, Object> champs(ILoggingEvent e) {
        List<KeyValuePair> paires = e.getKeyValuePairs() == null ? List.of() : e.getKeyValuePairs();
        return paires.stream().collect(Collectors.toMap(p -> p.key, p -> p.value));
    }

    /** Vérifie qu'on a exactement un refus, au niveau WARN, avec ces champs. */
    private void unSeulRefus(String station, String operation, String motif) {
        assertThat(capture.list).hasSize(1);
        ILoggingEvent e = capture.list.get(0);
        assertThat(e.getLevel()).isEqualTo(Level.WARN);
        assertThat(e.getMessage()).isEqualTo("parc.mouvement_refuse");
        assertThat(champs(e)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "parc.station", station, "parc.operation", operation, "parc.motif", motif));
    }

    @Test
    void un_retrait_a_une_station_sans_velo_est_refuse_aucun_velo() {
        assertThatThrownBy(() -> service.retirer("ST-GARE")).isInstanceOf(MouvementImpossible.class);
        unSeulRefus("ST-GARE", "retrait", "aucun_velo");
    }

    @Test
    void un_retrait_a_une_station_hors_service_est_refuse() {
        assertThatThrownBy(() -> service.retirer("ST-PEYROU")).isInstanceOf(StationIndisponible.class);
        unSeulRefus("ST-PEYROU", "retrait", "station_hors_service");
    }

    @Test
    void un_retrait_a_une_station_inconnue_est_refuse() {
        assertThatThrownBy(() -> service.retirer("ST-AILLEURS")).isInstanceOf(StationIntrouvable.class);
        unSeulRefus("inconnue", "retrait", "station_introuvable");
    }

    @Test
    void un_depot_a_une_station_inconnue_est_refuse() {
        assertThatThrownBy(() -> service.deposer("ST-AILLEURS", "V-0006"))
                .isInstanceOf(StationIntrouvable.class);
        unSeulRefus("inconnue", "depot", "station_introuvable");
    }

    @Test
    void un_code_saisi_n_est_jamais_recopie_dans_le_journal() {
        //  Le code arrive de l'utilisateur, relayé par le service des locations.
        String saisi = "Zx9!Vole-Tandem camille.rey@etu.umontpellier.fr";
        assertThatThrownBy(() -> service.retirer(saisi)).isInstanceOf(StationIntrouvable.class);
        assertThatThrownBy(() -> service.deposer("ST-ZXVOLETANDEM", "V-0006"))
                .isInstanceOf(StationIntrouvable.class);

        assertThat(capture.list).hasSize(2)
                .allSatisfy(e -> assertThat(champs(e)).containsEntry("parc.station", "inconnue"))
                .allSatisfy(e -> assertThat(champs(e).values().toString())
                        .doesNotContain("Zx9", "camille", "ZXVOLETANDEM"));
    }

    @Test
    void un_depot_a_une_station_hors_service_est_refuse() {
        assertThatThrownBy(() -> service.deposer("ST-PEYROU", "V-0006"))
                .isInstanceOf(StationIndisponible.class);
        unSeulRefus("ST-PEYROU", "depot", "station_hors_service");
    }

    @Test
    void un_depot_d_un_velo_inconnu_est_refuse() {
        assertThatThrownBy(() -> service.deposer("ST-ARCEAUX", "V-9999"))
                .isInstanceOf(MouvementImpossible.class);
        unSeulRefus("ST-ARCEAUX", "depot", "velo_inconnu");
    }

    @Test
    void un_depot_d_un_velo_qui_n_est_pas_en_course_est_refuse() {
        //  V-0001 est disponible à ST-ARCEAUX : il n'a jamais été retiré.
        assertThatThrownBy(() -> service.deposer("ST-MOSSON", "V-0001"))
                .isInstanceOf(MouvementImpossible.class);
        unSeulRefus("ST-MOSSON", "depot", "velo_pas_en_course");
    }

    @Test
    void un_depot_a_une_station_pleine_est_refuse_bornes_pleines() {
        //  ST-MOSSON : 10 bornes, 3 vélos. On y rend 7 vélos retirés à ST-COMEDIE,
        //  ce qui la remplit, puis on tente d'y rendre un vélo de ST-ARCEAUX.
        for (int i = 0; i < 7; i++) {
            String velo = service.retirer("ST-COMEDIE").identifiant();
            service.deposer("ST-MOSSON", velo);
        }
        String enTrop = service.retirer("ST-ARCEAUX").identifiant();
        assertThat(capture.list).isEmpty();

        assertThatThrownBy(() -> service.deposer("ST-MOSSON", enTrop))
                .isInstanceOf(MouvementImpossible.class);
        unSeulRefus("ST-MOSSON", "depot", "bornes_pleines");
    }

    @Test
    void un_mouvement_reussi_et_une_lecture_n_ecrivent_rien() {
        String velo = service.retirer("ST-COMEDIE").identifiant();
        service.deposer("ST-ARCEAUX", velo);
        service.stations();
        service.indiceRotation("ST-COMEDIE");
        assertThatThrownBy(() -> service.station("ST-AILLEURS"))
                .isInstanceOf(StationIntrouvable.class);

        assertThat(capture.list).isEmpty();
    }
}
