package hai913i.tp3.locations.parc;

/**
 * Le service du parc a répondu, mais d'une façon qu'aucun cas prévu n'explique :
 * un code de statut inattendu (500, 400…) ou un corps vide.
 *
 * <p>C'est une {@link ParcIndisponible} : pour l'appelant, rien ne change (503).
 * La sous-classe existe pour l'observabilité : une station hors service (503 du
 * parc) est un état normal, alors qu'une réponse anormale signale un défaut qu'il
 * faut corriger (journal ERROR, motif {@code parc_reponse_anormale}).</p>
 */
public class ParcReponseAnormale extends ParcIndisponible {

    public ParcReponseAnormale(String message) {
        super(message);
    }
}
