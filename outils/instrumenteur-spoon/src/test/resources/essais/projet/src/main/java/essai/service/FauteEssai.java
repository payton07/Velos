package essai.service;

/** Une faute du métier : sa classe n'est pas un composant. */
public class FauteEssai extends RuntimeException {

    private final String code;

    public FauteEssai(String code) {
        super("faute : " + code);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
