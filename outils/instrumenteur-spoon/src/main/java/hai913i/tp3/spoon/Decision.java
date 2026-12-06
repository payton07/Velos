package hai913i.tp3.spoon;

/**
 * Ce que la règle a décidé pour une méthode.
 *
 * <p>La signature ne porte que les types des paramètres, jamais leurs noms : le
 * rapport est une preuve conservée, et un nom comme celui du mot de passe n'a pas à
 * y figurer.</p>
 *
 * @param classe    le nom simple de la classe (nom imbriqué compris, séparé par un point)
 * @param signature le nom de la méthode et les types simples de ses paramètres
 * @param raison    pourquoi la méthode est écartée, ou {@code null} si elle est annotée
 * @param nomSpan   le nom du span posé, ou {@code null} si elle est écartée
 * @param detail    une précision sur la raison (la méthode par laquelle passe un motif
 *                  transitif), types seulement ; chaîne vide sinon
 */
public record Decision(String classe, String signature, Raison raison, String nomSpan, String detail) {

    public Decision {
        if ((raison == null) == (nomSpan == null)) {
            throw new IllegalArgumentException("une décision est soit annotée, soit écartée");
        }
        detail = detail == null ? "" : detail;
    }

    public static Decision annotee(String classe, String signature, String nomSpan) {
        return new Decision(classe, signature, null, nomSpan, "");
    }

    public static Decision ecartee(String classe, String signature, Raison raison, String detail) {
        return new Decision(classe, signature, raison, null, detail);
    }

    public boolean estAnnotee() {
        return nomSpan != null;
    }

    /** L'ordre du rapport : par classe, puis par signature. */
    public String cleDeTri() {
        return classe + "#" + signature;
    }
}
