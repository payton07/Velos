package essai.service;

import java.util.Set;

import org.springframework.stereotype.Component;

/**
 * Un composant sans aucune annotation de span : l'import doit être ajouté une seule
 * fois, pour deux méthodes annotées.
 */
@Component
public class AbonnesEssai {

    private static final Set<String> CONNUS = Set.of("a@exemple.org");

    //  Aucun paramètre ne doit devenir un attribut de span.
    public boolean verifier(String courriel, String motDePasse) {
        return CONNUS.contains(courriel) && motDePasse != null && !motDePasse.isEmpty();
    }

    public boolean connu(String courriel) {
        return CONNUS.contains(courriel);
    }
}
