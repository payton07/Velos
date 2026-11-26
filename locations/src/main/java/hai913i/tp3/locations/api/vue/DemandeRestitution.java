package hai913i.tp3.locations.api.vue;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;

/**
 * Ce qu'il faut fournir pour rendre un vélo.
 *
 * @param codeStation station où déposer le vélo
 */
public record DemandeRestitution(@NotBlank @Pattern(regexp = CodeStation.MOTIF) String codeStation) {
}
