package hai913i.tp3.locations.api.vue;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/**
 * Une demande imprimée en entier ne montre rien (étape A3).
 *
 * <p>La représentation par défaut d'un enregistrement contient tous ses champs.</p>
 */
class DemandeLocationTest {

    @Test
    void la_representation_ne_contient_aucune_valeur_ni_nom_de_champ_sensible() {
        var demande = new DemandeLocation("Zx9!Vole-Tandem", "camille.rey@etu.umontpellier.fr",
                                          "Zx9!Vole-Tandem");

        assertThat(demande.toString())
                .isEqualTo("DemandeLocation[valeurs masquées]")
                .doesNotContain("Zx9", "camille", "umontpellier", "motDePasse");
    }

    @Test
    void tous_les_codes_du_parc_ont_la_forme_attendue() {
        for (String code : new String[] {"ST-COMEDIE", "ST-ARCEAUX", "ST-PEYROU", "ST-GARE",
                                         "ST-MOSSON", "ST-TRIOLET", "ST-AILLEURS"}) {
            assertThat(code).matches(CodeStation.MOTIF);
        }
        assertThat("st-comedie").doesNotMatch(CodeStation.MOTIF);
        assertThat("Zx9!Vole-Tandem").doesNotMatch(CodeStation.MOTIF);
        assertThat("camille.rey@etu.umontpellier.fr").doesNotMatch(CodeStation.MOTIF);
    }
}
