package hai913i.tp3.spoon;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Le nom du span : un préfixe de domaine, puis le nom de la méthode en snake_case.
 *
 * <p>C'est la forme des noms qu'on a écrits à la main ({@code abonne.verification},
 * {@code parc.consolidation_indice}), celle que contrôle {@code controler-traces.mjs}
 * (« un nom métier, jamais une route ») : des minuscules, des points et des tirets bas.</p>
 */
public final class NomOperation {

    /** Ce que {@code controler-traces.mjs} accepte comme nom métier (NOM_METIER). */
    public static final Pattern NOM_METIER = Pattern.compile("^[a-z]+(\\.[a-z_]+)+$");

    private static final Pattern MINUSCULE_PUIS_MAJUSCULE = Pattern.compile("([a-z0-9])([A-Z])");
    private static final Pattern SIGLE_PUIS_MOT = Pattern.compile("([A-Z]+)([A-Z][a-z])");

    private NomOperation() {
    }

    /** {@code publierDisponibilitesInitiales} devient {@code publier_disponibilites_initiales}. */
    public static String enSnakeCase(String nomMethode) {
        String s = MINUSCULE_PUIS_MAJUSCULE.matcher(nomMethode).replaceAll("$1_$2");
        s = SIGLE_PUIS_MOT.matcher(s).replaceAll("$1_$2");
        return s.toLowerCase(Locale.ROOT);
    }

    /**
     * Le nom complet, vérifié.
     *
     * @throws IllegalStateException si le nom obtenu n'est pas un nom métier (un chiffre
     *         dans le nom de la méthode, par exemple) : on préfère s'arrêter qu'émettre
     *         un span que le contrôle B2 refuserait
     */
    public static String de(String prefixe, String nomMethode) {
        String nom = prefixe + "." + enSnakeCase(nomMethode);
        if (!NOM_METIER.matcher(nom).matches()) {
            throw new IllegalStateException("nom de span non conforme : " + nom);
        }
        return nom;
    }
}
