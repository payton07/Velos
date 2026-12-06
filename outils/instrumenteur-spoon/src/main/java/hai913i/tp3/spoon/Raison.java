package hai913i.tp3.spoon;

/**
 * Pourquoi une méthode de la couche service n'a pas reçu {@code @WithSpan}.
 *
 * <p>Les codes sont testés dans cet ordre : une méthode écartée pour plusieurs
 * raisons ne porte que la première. Les quatre premières disent que la méthode
 * n'est pas une opération du service ; les quatre suivantes, qu'un span y existe
 * déjà ou qu'en ajouter un changerait ce que la télémétrie publie.</p>
 */
public enum Raison {

    /** La classe n'est ni un {@code @Service} ni un {@code @Component} : une faute, un record. */
    HORS_COMPOSANT("la classe n'est ni @Service ni @Component"),

    /** Une méthode privée ou de paquet : un détail de la classe, pas une opération. */
    NON_PUBLIQUE("la méthode n'est pas publique"),

    /** Une fonction utilitaire : Spring ne passe pas par elle, et elle n'a pas d'état. */
    STATIQUE("la méthode est statique"),

    /** Aucun corps : rien à mesurer. */
    ABSTRAITE("la méthode est abstraite"),

    /** Déjà instrumentée à la main : on n'annote pas deux fois (et une seconde passe ne change rien). */
    DEJA_WITHSPAN("la méthode porte déjà @WithSpan"),

    /** Le corps ouvre son propre span : l'annotation en ajouterait un second, autour. */
    SPAN_EXPLICITE("le corps ouvre un span explicite (spanBuilder)"),

    /**
     * Le corps lit le span courant, directement ou par une méthode de sa classe :
     * sous l'annotation, ce ne serait plus le même span.
     */
    SPAN_COURANT("le corps lit Span.current(), directement ou par une méthode de sa classe"),

    /**
     * Le corps construit une exception à partir d'un paramètre, directement, dans un
     * lambda, ou par une méthode de sa classe écartée pour ce motif : sous l'annotation,
     * l'agent enregistrerait son message, qui recopie la saisie.
     */
    FAUTE_RECOPIE_PARAMETRE(
            "le corps construit une exception à partir d'un paramètre, ou appelle une méthode qui le fait");

    private final String explication;

    Raison(String explication) {
        this.explication = explication;
    }

    /** Une phrase, recopiée dans le rapport. */
    public String explication() {
        return explication;
    }
}
