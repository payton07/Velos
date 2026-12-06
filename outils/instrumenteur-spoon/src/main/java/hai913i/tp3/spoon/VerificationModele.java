package hai913i.tp3.spoon;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Stream;

import spoon.Launcher;
import spoon.reflect.declaration.CtAnnotation;
import spoon.reflect.declaration.CtCompilationUnit;
import spoon.reflect.declaration.CtImport;
import spoon.reflect.declaration.CtMethod;
import spoon.reflect.declaration.CtType;
import spoon.reflect.reference.CtTypeReference;
import spoon.reflect.visitor.filter.TypeFilter;

/**
 * La preuve, faite sur le modèle, que la copie ne diffère de l'original que par les
 * annotations de la règle.
 *
 * <pre>
 * java -jar instrumenteur-spoon.jar --verifier --source parc --sortie target/spoon/parc [--classpath &lt;cp&gt;]
 * </pre>
 *
 * <p>On relit avec Spoon l'original et la copie. Sur l'original, on rejoue la règle pour
 * savoir quelles méthodes devaient être annotées, et sous quel nom. Dans le modèle de la
 * copie, on vérifie que chacune porte bien {@code @WithSpan} avec ce nom, puis on retire ces
 * annotations, et l'import de {@code WithSpan} s'il ne sert plus. On imprime alors chaque
 * unité de la copie et l'unité correspondante de l'original avec la même imprimante :
 * les deux textes doivent être identiques. Ainsi, rien d'autre n'a changé, ni un nom, ni
 * une instruction, ni un commentaire que Spoon garde dans son modèle. Les fichiers que la
 * règle ne touche pas doivent, eux, être identiques octet pour octet.</p>
 *
 * <p>Code de sortie : 0 si tout est identique, 1 sinon, 2 pour un usage incorrect.</p>
 */
public final class VerificationModele {

    private VerificationModele() {
    }

    /** Le résultat : une ligne par constat, et le nombre d'écarts. */
    public record Resultat(List<String> lignes, int ecarts) {
    }

    public static int executer(String... args) {
        Path source = null;
        Path sortie = null;
        String classpath = null;
        Map<String, String> prefixes = new TreeMap<>();
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--verifier" -> { }
                case "--source" -> source = Path.of(args[++i]);
                case "--sortie" -> sortie = Path.of(args[++i]);
                case "--classpath" -> classpath = args[++i];
                case "--prefixe" -> {
                    String[] paire = args[++i].split("=", 2);
                    prefixes.put(paire[0], paire[1]);
                }
                default -> {
                    System.err.println("usage : option inconnue : " + args[i]);
                    return 2;
                }
            }
        }
        if (source == null || sortie == null || !Files.isDirectory(sortie)) {
            System.err.println("usage : --verifier --source <module> --sortie <copie existante> [--classpath <cp>]");
            return 2;
        }
        try {
            Resultat r = verifier(Instrumenteur.reel(source), Instrumenteur.reel(sortie), classpath,
                    prefixes.isEmpty() ? RegleInstrumentation.PREFIXES : prefixes);
            r.lignes().forEach(System.out::println);
            return r.ecarts() == 0 ? 0 : 1;
        } catch (IOException | RuntimeException e) {
            System.err.println("ECHEC : " + e);
            return 1;
        }
    }

    public static Resultat verifier(Path source, Path copie, String classpath, Map<String, String> prefixes)
            throws IOException {
        List<String> lignes = new ArrayList<>();
        int ecarts = 0;

        Launcher original = Instrumenteur.lancer(source, classpath);
        Launcher transforme = Instrumenteur.lancer(copie, classpath);

        //  Ce que la règle devait poser, rejoué sur l'original : classe#signature -> nom du span.
        Map<String, String> attendues = new TreeMap<>();
        for (Decision d : new RegleInstrumentation(prefixes, true).decider(original.getModel()).decisions()) {
            if (d.estAnnotee()) {
                attendues.put(d.cleDeTri(), d.nomSpan());
            }
        }

        //  Dans la copie : chaque annotation attendue est présente, avec son nom, et on la retire.
        Set<CtCompilationUnit> touchees = new HashSet<>();
        Map<String, String> trouvees = new TreeMap<>();
        for (CtType<?> t : RegleInstrumentation.classesExaminees(transforme.getModel())) {
            for (CtMethod<?> m : t.getMethods()) {
                String cle = RegleInstrumentation.nomDeClasse(t) + "#" + RegleInstrumentation.signature(m);
                if (!attendues.containsKey(cle)) {
                    continue;
                }
                for (CtAnnotation<?> a : new ArrayList<>(m.getAnnotations())) {
                    if (RegleInstrumentation.WITH_SPAN.equals(a.getAnnotationType().getQualifiedName())) {
                        Object valeur = a.getValueAsObject("value");
                        trouvees.put(cle, String.valueOf(valeur));
                        m.removeAnnotation(a);
                        touchees.add(m.getPosition().getCompilationUnit());
                    }
                }
            }
        }
        for (Map.Entry<String, String> e : attendues.entrySet()) {
            String obtenu = trouvees.get(e.getKey());
            if (!e.getValue().equals(obtenu)) {
                lignes.add("ECART   " + e.getKey() + " : @WithSpan(\"" + e.getValue() + "\") attendu, "
                        + (obtenu == null ? "absent" : "@WithSpan(\"" + obtenu + "\")"));
                ecarts++;
            } else {
                lignes.add("ANNOTEE " + e.getKey() + " @WithSpan(\"" + obtenu + "\"), retirée du modèle de la copie");
            }
        }
        for (CtCompilationUnit u : touchees) {
            boolean encoreUtilise = !u.getElements(new TypeFilter<CtTypeReference<?>>(CtTypeReference.class)).stream()
                    .filter(r -> !(r.getParent() instanceof CtImport))
                    .filter(r -> RegleInstrumentation.WITH_SPAN.equals(r.getQualifiedName()))
                    .toList().isEmpty();
            if (!encoreUtilise) {
                u.getImports().removeIf(i -> i.getReference() instanceof CtTypeReference<?> r
                        && RegleInstrumentation.WITH_SPAN.equals(r.getQualifiedName()));
            }
        }

        //  Chaque unité, imprimée de la même façon des deux côtés.
        Map<String, CtCompilationUnit> avant = unites(original, source);
        Map<String, CtCompilationUnit> apres = unites(transforme, copie);
        int ecartsUnites = 0;
        Set<String> relues = new TreeSet<>(avant.keySet());
        relues.addAll(apres.keySet());
        for (String relatif : relues) {
            CtCompilationUnit a = avant.get(relatif);
            CtCompilationUnit b = apres.get(relatif);
            if (a == null || b == null) {
                lignes.add("ECART   " + relatif + " : présente d'un seul côté");
                ecarts++;
                ecartsUnites++;
                continue;
            }
            String texteA = Instrumenteur.imprimer(original.getEnvironment(), a);
            String texteB = Instrumenteur.imprimer(transforme.getEnvironment(), b);
            if (!texteA.equals(texteB)) {
                lignes.add("ECART   " + relatif + " : " + premiereDifference(texteA, texteB));
                ecarts++;
                ecartsUnites++;
            }
        }
        lignes.add("modèle  " + relues.size() + " unité(s) imprimée(s) des deux côtés, "
                + (relues.size() - ecartsUnites) + " identique(s) après retrait des annotations de la règle");

        //  Les fichiers, octet pour octet, sauf les unités que la règle a réécrites.
        Set<String> reecrites = new TreeSet<>();
        for (CtCompilationUnit u : touchees) {
            reecrites.add(relatif(copie, u.getFile().toPath()));
        }
        List<String> fichiersSource = fichiers(source);
        List<String> fichiersCopie = fichiers(copie);
        if (!fichiersSource.equals(fichiersCopie)) {
            lignes.add("ECART   les fichiers diffèrent : " + difference(fichiersSource, fichiersCopie));
            ecarts++;
        }
        int identiques = 0;
        for (String f : fichiersSource) {
            if (reecrites.contains(f) || !fichiersCopie.contains(f)) {
                continue;
            }
            if (Arrays.equals(Files.readAllBytes(source.resolve(f)), Files.readAllBytes(copie.resolve(f)))) {
                identiques++;
            } else {
                lignes.add("ECART   " + f + " : modifié alors que la règle n'y pose rien");
                ecarts++;
            }
        }
        lignes.add("octets  " + identiques + " fichier(s) identique(s) octet pour octet ; réécrit(s) : "
                + (reecrites.isEmpty() ? "aucun" : String.join(", ", reecrites)));
        lignes.add(ecarts == 0 ? "OK : la copie ne diffère de l'original que par les annotations de la règle."
                : "ECHEC : " + ecarts + " écart(s).");
        return new Resultat(lignes, ecarts);
    }

    private static Map<String, CtCompilationUnit> unites(Launcher l, Path module) {
        Map<String, CtCompilationUnit> parChemin = new TreeMap<>();
        for (CtCompilationUnit u : l.getFactory().CompilationUnit().getMap().values()) {
            if (u.getFile() != null) {
                parChemin.put(relatif(module, u.getFile().toPath()), u);
            }
        }
        return parChemin;
    }

    private static String relatif(Path module, Path fichier) {
        return module.relativize(Instrumenteur.reel(fichier)).toString().replace(File.separatorChar, '/');
    }

    private static List<String> fichiers(Path racine) throws IOException {
        Path cible = racine.resolve("target");
        try (Stream<Path> s = Files.walk(racine)) {
            return s.filter(Files::isRegularFile).filter(p -> !p.startsWith(cible))
                    .map(p -> racine.relativize(p).toString().replace(File.separatorChar, '/')).sorted().toList();
        }
    }

    private static String difference(List<String> a, List<String> b) {
        List<String> seulsA = a.stream().filter(x -> !b.contains(x)).toList();
        List<String> seulsB = b.stream().filter(x -> !a.contains(x)).toList();
        return "seulement à l'origine " + seulsA + ", seulement dans la copie " + seulsB;
    }

    /** La première ligne qui diffère, pour le message d'écart. */
    static String premiereDifference(String a, String b) {
        String[] la = a.split("\n", -1);
        String[] lb = b.split("\n", -1);
        for (int i = 0; i < Math.max(la.length, lb.length); i++) {
            String x = i < la.length ? la[i] : "(fin)";
            String y = i < lb.length ? lb[i] : "(fin)";
            if (!x.equals(y)) {
                return "ligne " + (i + 1) + " imprimée, original [" + x.strip() + "], copie [" + y.strip() + "]";
            }
        }
        return "fins de fichier différentes";
    }
}
