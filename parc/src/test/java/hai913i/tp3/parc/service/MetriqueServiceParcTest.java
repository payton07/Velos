package hai913i.tp3.parc.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Collectors;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import hai913i.tp3.parc.depot.ParcDepot;
import hai913i.tp3.parc.domaine.EtatVelo;
import hai913i.tp3.parc.domaine.Station;
import hai913i.tp3.parc.domaine.Velo;
import io.opentelemetry.api.OpenTelemetry;
import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.sdk.metrics.SdkMeterProvider;
import io.opentelemetry.sdk.metrics.data.AggregationTemporality;
import io.opentelemetry.sdk.metrics.data.LongPointData;
import io.opentelemetry.sdk.metrics.data.MetricData;
import io.opentelemetry.sdk.metrics.data.MetricDataType;
import io.opentelemetry.sdk.testing.exporter.InMemoryMetricReader;

/**
 * La jauge {@code parc.velos.disponibles} (bonus D3).
 *
 * <p>Sans Spring et sans base : {@link ServiceParc} est construit à la main sur un
 * dépôt en mémoire qui reprend les six stations du parc de départ. Chaque test a son
 * propre fournisseur de métriques et son propre lecteur en mémoire : aucune valeur ne
 * passe d'un test à l'autre.</p>
 */
class MetriqueServiceParcTest {

    private static final AttributeKey<String> STATION = AttributeKey.stringKey("parc.station");

    /** Les valeurs de départ, celles de DonneesInitiales. */
    private static final Map<String, Long> DEPART = Map.of(
            "ST-ARCEAUX", 4L, "ST-COMEDIE", 7L, "ST-GARE", 0L,
            "ST-MOSSON", 3L, "ST-PEYROU", 5L, "ST-TRIOLET", 2L);

    /**
     * Le parc de départ, en mémoire et modifiable : un retrait et un dépôt changent
     * vraiment l'état des vélos. Seule différence avec DonneesInitiales : ST-TRIOLET n'a
     * que trois bornes, toutes occupées (deux vélos disponibles, un en maintenance), pour
     * qu'on puisse y essayer un dépôt refusé, bornes pleines.
     */
    private static final class DepotMemoire implements ParcDepot {
        private final List<Station> stations = List.of(
                new Station("ST-ARCEAUX", "Les Arceaux", 12, false),
                new Station("ST-COMEDIE", "Place de la Comédie", 20, false),
                new Station("ST-GARE", "Gare Saint-Roch", 16, false),
                new Station("ST-MOSSON", "Mosson", 10, false),
                new Station("ST-PEYROU", "Promenade du Peyrou", 8, true),
                new Station("ST-TRIOLET", "Campus Triolet", 3, false));
        private final List<Velo> velos = new ArrayList<>();

        DepotMemoire() {
            int numero = 1;
            for (Station s : stations) {
                for (int i = 0; i < DEPART.get(s.code()); i++) {
                    velos.add(new Velo(String.format("V-%04d", numero++), s.code(), EtatVelo.DISPONIBLE));
                }
            }
            velos.add(new Velo(String.format("V-%04d", numero), "ST-TRIOLET", EtatVelo.MAINTENANCE));
        }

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
            remplacer(identifiant, new Velo(identifiant, null, EtatVelo.EN_COURSE));
        }

        @Override
        public void deposer(String identifiant, String code) {
            remplacer(identifiant, new Velo(identifiant, code, EtatVelo.DISPONIBLE));
        }

        private void remplacer(String identifiant, Velo nouveau) {
            velos.replaceAll(v -> v.identifiant().equals(identifiant) ? nouveau : v);
        }

        @Override
        public int totalVelos() {
            return velos.size();
        }
    }

    private InMemoryMetricReader lecteur;
    private SdkMeterProvider fournisseur;
    private ServiceParc service;

    @BeforeEach
    void preparer() {
        lecteur = InMemoryMetricReader.create();
        fournisseur = SdkMeterProvider.builder().registerMetricReader(lecteur).build();
        service = new ServiceParc(new DepotMemoire(), 0, OpenTelemetry.noop().getTracer("test"),
                                  fournisseur.get("test"));
    }

    @AfterEach
    void fermer() {
        fournisseur.close();
    }

    /** La seule métrique produite, qui doit être la jauge. */
    private MetricData jauge() {
        Collection<MetricData> metriques = lecteur.collectAllMetrics();
        assertThat(metriques).hasSize(1);
        return metriques.iterator().next();
    }

    /** Les points de la jauge, par station. */
    private Map<String, Long> points() {
        Collection<MetricData> metriques = lecteur.collectAllMetrics();
        if (metriques.isEmpty()) {
            return Map.of();
        }
        assertThat(metriques).hasSize(1);
        Collection<LongPointData> lus = metriques.iterator().next().getLongSumData().getPoints();
        for (LongPointData p : lus) {
            //  Une seule dimension : parc.station, et rien d'autre.
            assertThat(p.getAttributes().asMap().keySet()).containsExactly(STATION);
        }
        return lus.stream().collect(Collectors.toMap(p -> p.getAttributes().get(STATION),
                                                     LongPointData::getValue));
    }

    @Test
    void avant_la_publication_initiale_rien_n_est_mesure() {
        assertThat(points()).isEmpty();
    }

    @Test
    void la_publication_initiale_donne_six_points_aux_valeurs_de_la_base() {
        service.publierDisponibilitesInitiales();

        assertThat(points()).containsExactlyInAnyOrderEntriesOf(DEPART);
    }

    @Test
    void un_second_appel_ne_double_pas_la_jauge() {
        service.publierDisponibilitesInitiales();
        service.publierDisponibilitesInitiales();

        assertThat(points()).containsExactlyInAnyOrderEntriesOf(DEPART);
    }

    @Test
    void la_jauge_est_une_somme_non_monotone_cumulative_en_velos() {
        service.publierDisponibilitesInitiales();

        MetricData m = jauge();
        assertThat(m.getName()).isEqualTo("parc.velos.disponibles");
        assertThat(m.getUnit()).isEqualTo("{velo}");
        assertThat(m.getDescription()).isNotBlank();
        assertThat(m.getType()).isEqualTo(MetricDataType.LONG_SUM);
        assertThat(m.getLongSumData().isMonotonic()).isFalse();
        assertThat(m.getLongSumData().getAggregationTemporality())
                .isEqualTo(AggregationTemporality.CUMULATIVE);
    }

    @Test
    void un_retrait_reussi_retire_un_velo_a_sa_station_et_a_elle_seule() {
        service.publierDisponibilitesInitiales();

        service.retirer("ST-MOSSON");

        Map<String, Long> attendu = new HashMap<>(DEPART);
        attendu.put("ST-MOSSON", 2L);
        assertThat(points()).containsExactlyInAnyOrderEntriesOf(attendu);
    }

    @Test
    void un_depot_reussi_rend_un_velo_a_la_station_de_depot() {
        service.publierDisponibilitesInitiales();
        Velo velo = service.retirer("ST-MOSSON");

        service.deposer("ST-ARCEAUX", velo.identifiant());

        Map<String, Long> attendu = new HashMap<>(DEPART);
        attendu.put("ST-MOSSON", 2L);
        attendu.put("ST-ARCEAUX", 5L);
        assertThat(points()).containsExactlyInAnyOrderEntriesOf(attendu);
    }

    @Test
    void vider_une_station_puis_la_remplir_suit_exactement_la_base() {
        service.publierDisponibilitesInitiales();
        List<Velo> sortis = new ArrayList<>();
        for (int i = 0; i < 3; i++) {
            sortis.add(service.retirer("ST-MOSSON"));
        }
        assertThat(points()).containsEntry("ST-MOSSON", 0L);

        for (Velo v : sortis) {
            service.deposer("ST-MOSSON", v.identifiant());
        }
        assertThat(points()).containsExactlyInAnyOrderEntriesOf(DEPART);
        assertThat(points().get("ST-MOSSON")).isEqualTo((long) service.disponibles("ST-MOSSON"));
    }

    @Test
    void aucun_refus_ne_touche_la_jauge_ni_ne_cree_de_point_inconnue() {
        service.publierDisponibilitesInitiales();
        Velo enCourse = service.retirer("ST-COMEDIE");
        Map<String, Long> avant = points();

        //  aucun vélo
        assertThatThrownBy(() -> service.retirer("ST-GARE")).isInstanceOf(MouvementImpossible.class);
        //  station introuvable, au retrait comme au dépôt
        assertThatThrownBy(() -> service.retirer("ST-ZXVOLETANDEM")).isInstanceOf(StationIntrouvable.class);
        assertThatThrownBy(() -> service.deposer("ST-ZXVOLETANDEM", enCourse.identifiant()))
                .isInstanceOf(StationIntrouvable.class);
        //  station hors service, au retrait comme au dépôt
        assertThatThrownBy(() -> service.retirer("ST-PEYROU")).isInstanceOf(StationIndisponible.class);
        assertThatThrownBy(() -> service.deposer("ST-PEYROU", enCourse.identifiant()))
                .isInstanceOf(StationIndisponible.class);
        //  bornes pleines
        assertThatThrownBy(() -> service.deposer("ST-TRIOLET", enCourse.identifiant()))
                .isInstanceOf(MouvementImpossible.class);
        //  vélo inconnu, vélo qui n'est pas en course
        assertThatThrownBy(() -> service.deposer("ST-ARCEAUX", "V-9999")).isInstanceOf(MouvementImpossible.class);
        assertThatThrownBy(() -> service.deposer("ST-ARCEAUX", "V-0001")).isInstanceOf(MouvementImpossible.class);

        Map<String, Long> apres = points();
        assertThat(apres).isEqualTo(avant);
        assertThat(apres).hasSize(6).doesNotContainKey(ServiceParc.STATION_INCONNUE);
        assertThat(apres.keySet()).allMatch(code -> code.matches("^ST-[A-Z]{2,20}$"));
    }
}
