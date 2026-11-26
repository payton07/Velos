package hai913i.tp3.locations.api.vue;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;

/**
 * Ce qu'il faut fournir pour ouvrir une location.
 *
 * <p>La demande porte une adresse électronique complète et un mot de passe,
 * parce que le service doit reconnaître l'abonné.
 * Les deux sont de vraies données sensibles et doivent être traitées ainsi comme indiqué.</p>
 *
 * @param codeStation station où retirer le vélo
 * @param courriel    adresse de l'abonné
 * @param motDePasse  mot de passe de l'abonné
 */
public record DemandeLocation(@NotBlank @Pattern(regexp = CodeStation.MOTIF) String codeStation,
                              @NotBlank @Email String courriel,
                              @NotBlank String motDePasse) {

    /**
     * Ne montre aucune valeur.
     *
     * <p>La version par défaut d'un enregistrement imprime tous ses champs, donc
     * l'adresse et le mot de passe : une seule ligne {@code log.info("{}", demande)}
     * suffirait à les faire sortir. On n'imprime pas non plus le code de station,
     * qui peut n'avoir pas encore été validé.</p>
     */
    @Override
    public String toString() {
        return "DemandeLocation[valeurs masquées]";
    }
}
