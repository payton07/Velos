package hai913i.tp3.locations.parc;

/**
 * Le service du parc n'a pas répondu du tout (arrêté, réseau coupé, délai dépassé).
 *
 * <p>C'est une {@link ParcIndisponible} : pour l'appelant, rien ne change (503).
 * La sous-classe existe pour l'observabilité : la couche service distingue ainsi une
 * panne, qui demande une intervention (journal ERROR), d'un refus normal du parc
 * (journal WARN). Voir la grille A1, ligne 4.</p>
 */
public class ParcInjoignable extends ParcIndisponible {

    public ParcInjoignable(String message, Throwable cause) {
        super(message, cause);
    }
}
