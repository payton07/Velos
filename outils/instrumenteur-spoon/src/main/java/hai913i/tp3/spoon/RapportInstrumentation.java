package hai913i.tp3.spoon;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;

/**
 * Le rapport d'une passe de l'instrumenteur, en texte et en JSON.
 *
 * <p>Il est fait pour être conservé et comparé d'une exécution à l'autre : les lignes
 * sont triées, et il ne contient ni date, ni chemin absolu, ni nom de paramètre. Deux
 * passes sur les mêmes sources donnent donc deux rapports identiques.</p>
 *
 * @param projet          le nom du dossier du module (parc, locations)
 * @param naif            vrai pour la règle naïve, sans SPAN_COURANT ni FAUTE_RECOPIE_PARAMETRE
 * @param decisions       une décision par méthode, triée
 * @param unitesModifiees les fichiers réécrits, en chemins relatifs au module, triés
 * @param impression      comment ils ont été réécrits
 */
public record RapportInstrumentation(String projet, boolean naif, List<Decision> decisions,
                                     List<String> unitesModifiees, String impression) {

    /** La version de Spoon avec laquelle l'outil a été construit (filtrée par Maven). */
    public static String versionSpoon() {
        try (InputStream in = RapportInstrumentation.class.getResourceAsStream("/instrumenteur.properties")) {
            Properties p = new Properties();
            if (in != null) {
                p.load(in);
            }
            return p.getProperty("spoon.version", "inconnue");
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private String mode() {
        return naif ? "règle naïve (sans SPAN_COURANT ni FAUTE_RECOPIE_PARAMETRE)" : "règle complète";
    }

    private long annotees() {
        return decisions.stream().filter(Decision::estAnnotee).count();
    }

    /** Le texte, une ligne par méthode, puis les totaux. */
    public String enTexte() {
        List<String> l = new ArrayList<>();
        l.add("Instrumentation par transformation de source (bonus D1), Spoon " + versionSpoon());
        l.add("Projet : " + projet + "   Mode : " + mode());
        l.add("");
        l.addAll(List.of(RegleInstrumentation.TEXTE.split("\n")));
        l.add("");
        int largeurClasse = Math.max(6, decisions.stream().mapToInt(d -> d.classe().length()).max().orElse(0));
        int largeurSig = Math.max(9, decisions.stream().mapToInt(d -> d.signature().length()).max().orElse(0));
        for (Decision d : decisions) {
            String debut = (d.estAnnotee() ? "ANNOTEE  " : "ECARTEE  ")
                    + pad(d.classe(), largeurClasse) + "  " + pad(d.signature(), largeurSig) + "  ";
            if (d.estAnnotee()) {
                l.add(debut + "@WithSpan(\"" + d.nomSpan() + "\")");
            } else {
                l.add(debut + d.raison() + (d.detail().isEmpty() ? "" : " (" + d.detail() + ")"));
            }
        }
        l.add("");
        l.add("Totaux : " + decisions.size() + " méthode(s) examinée(s), " + annotees() + " annotée(s), "
                + (decisions.size() - annotees()) + " écartée(s)");
        Map<Raison, Integer> parRaison = RegleInstrumentation.compter(decisions);
        for (Raison r : Raison.values()) {
            if (parRaison.containsKey(r)) {
                l.add("  " + pad(r.name(), 24) + " " + parRaison.get(r) + "   " + r.explication());
            }
        }
        l.add("Unités réécrites : " + (unitesModifiees.isEmpty() ? "aucune" : String.join(", ", unitesModifiees)));
        return String.join("\n", l) + "\n";
    }

    /** Le même contenu en JSON, écrit à la main pour ne dépendre d'aucune bibliothèque. */
    public String enJson() {
        StringBuilder s = new StringBuilder("{\n");
        s.append("  \"outil\": \"instrumenteur-spoon\",\n");
        s.append("  \"spoon\": ").append(chaine(versionSpoon())).append(",\n");
        s.append("  \"projet\": ").append(chaine(projet)).append(",\n");
        s.append("  \"mode\": ").append(chaine(naif ? "naif" : "complet")).append(",\n");
        s.append("  \"regle\": ").append(chaine(RegleInstrumentation.TEXTE.replace('\n', ' '))).append(",\n");
        s.append("  \"decisions\": [\n");
        for (int i = 0; i < decisions.size(); i++) {
            Decision d = decisions.get(i);
            s.append("    {\"classe\": ").append(chaine(d.classe()))
                    .append(", \"signature\": ").append(chaine(d.signature()))
                    .append(", \"decision\": ").append(chaine(d.estAnnotee() ? "annotee" : "ecartee"))
                    .append(", \"nomSpan\": ").append(d.estAnnotee() ? chaine(d.nomSpan()) : "null")
                    .append(", \"raison\": ").append(d.estAnnotee() ? "null" : chaine(d.raison().name()))
                    .append(", \"detail\": ").append(chaine(d.detail()))
                    .append('}').append(i + 1 < decisions.size() ? ",\n" : "\n");
        }
        s.append("  ],\n");
        s.append("  \"totaux\": {\"examinees\": ").append(decisions.size())
                .append(", \"annotees\": ").append(annotees()).append(", \"ecartees\": {");
        Map<Raison, Integer> parRaison = RegleInstrumentation.compter(decisions);
        List<String> paires = new ArrayList<>();
        for (Raison r : Raison.values()) {
            if (parRaison.containsKey(r)) {
                paires.add(chaine(r.name()) + ": " + parRaison.get(r));
            }
        }
        s.append(String.join(", ", paires)).append("}},\n");
        s.append("  \"unitesReecrites\": [");
        List<String> unites = unitesModifiees.stream().map(RapportInstrumentation::chaine).toList();
        s.append(String.join(", ", unites)).append("],\n");
        s.append("  \"impression\": ").append(chaine(unitesModifiees.isEmpty() ? "aucune" : impression)).append('\n');
        s.append("}\n");
        return s.toString();
    }

    private static String pad(String s, int n) {
        return s.length() >= n ? s : s + " ".repeat(n - s.length());
    }

    static String chaine(String v) {
        StringBuilder s = new StringBuilder("\"");
        for (char c : v.toCharArray()) {
            switch (c) {
                case '"' -> s.append("\\\"");
                case '\\' -> s.append("\\\\");
                case '\n' -> s.append("\\n");
                case '\r' -> s.append("\\r");
                case '\t' -> s.append("\\t");
                default -> {
                    if (c < 0x20) {
                        s.append(String.format("\\u%04x", (int) c));
                    } else {
                        s.append(c);
                    }
                }
            }
        }
        return s.append('"').toString();
    }
}
