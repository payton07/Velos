package hai913i.tp3.locations.api.vue;

/**
 * La forme d'un code de station, vérifiée à l'entrée du service (étape A3).
 *
 * <p>Tous les codes du parc ont cette forme ({@code ST-COMEDIE}, {@code ST-GARE}…).
 * Une entrée qui ne l'a pas est refusée en 400 avant d'atteindre le métier :
 * un texte quelconque (un mot de passe tapé au mauvais endroit, une adresse) ne
 * part donc jamais au parc et ne peut se retrouver dans aucun journal.
 * Un code bien formé mais inconnu ({@code ST-AILLEURS}) passe, et le parc
 * répond 404 comme avant.</p>
 */
public final class CodeStation {

    /** Expression régulière d'un code de station. */
    public static final String MOTIF = "ST-[A-Z]{2,20}";

    private CodeStation() {
    }
}
