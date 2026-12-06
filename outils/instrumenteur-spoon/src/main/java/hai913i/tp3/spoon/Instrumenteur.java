package hai913i.tp3.spoon;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Stream;

import spoon.Launcher;
import spoon.compiler.Environment;
import spoon.processing.ProcessingManager;
import spoon.reflect.CtModel;
import spoon.reflect.declaration.CtCompilationUnit;
import spoon.support.QueueProcessingManager;

/**
 * L'instrumenteur : lit un module, applique la règle R-D1, écrit une copie transformée.
 *
 * <pre>
 * java -jar instrumenteur-spoon.jar --source parc --sortie target/spoon/parc
 *      --rapport target/spoon/parc-regle [--classpath &lt;cp&gt;]
 * java -jar instrumenteur-spoon.jar --sans-garde --source parc --rapport target/spoon/parc-naif
 * </pre>
 *
 * <p>Le module source n'est jamais écrit. La sortie reçoit d'abord une copie octet pour
 * octet du module (sans son dossier {@code target}), puis on y réécrit les seules unités
 * de compilation que le processeur a modifiées : chacune est imprimée en entier depuis le
 * modèle, par l'imprimante standard de Spoon ({@link #imprimer}). Le texte n'est jamais
 * manipulé. {@link VerificationModele} prouve ensuite, sur le modèle, que rien d'autre que
 * les annotations n'a changé.</p>
 *
 * <p>Avec {@code --sans-garde}, on applique la règle naïve (sans SPAN_COURANT ni
 * FAUTE_RECOPIE_PARAMETRE) et on n'écrit que le rapport : il sert à chiffrer ce que ces
 * deux clauses évitent, sans produire de copie qu'on pourrait construire par erreur.</p>
 *
 * <p>Code de sortie : 0 en cas de succès, 1 si la transformation échoue, 2 pour un
 * usage incorrect (option manquante, sortie refusée).</p>
 */
public final class Instrumenteur {

    /** Les modules qu'aucune sortie ne doit viser. */
    static final List<String> MODULES_PROTEGES = List.of("parc", "locations");

    private Instrumenteur() {
    }

    public static void main(String[] args) {
        System.exit(executer(args));
    }

    /** Les options lues sur la ligne de commande. */
    record Options(Path source, Path sortie, Path rapport, String classpath, boolean sansGarde,
                   Map<String, String> prefixes) {
    }

    /** Une erreur d'usage : code 2. */
    static final class Usage extends RuntimeException {
        Usage(String message) {
            super(message);
        }
    }

    public static int executer(String... args) {
        if (Arrays.asList(args).contains("--verifier")) {
            return VerificationModele.executer(args);
        }
        Options o;
        try {
            o = lireOptions(args);
            verifierSortie(o);
        } catch (Usage e) {
            System.err.println("usage : " + e.getMessage());
            System.err.println("  --source <module> --sortie <dossier> --rapport <base> [--classpath <cp>] [--sans-garde]"
                    + " | --verifier --source <module> --sortie <copie>"
                    + " [--prefixe Classe=prefixe ...]");
            return 2;
        }
        try {
            RapportInstrumentation rapport = transformer(o);
            Path base = o.rapport();
            if (base.getParent() != null) {
                Files.createDirectories(base.getParent());
            }
            Files.writeString(Path.of(base + ".txt"), rapport.enTexte(), StandardCharsets.UTF_8);
            if (!o.sansGarde()) {
                Files.writeString(Path.of(base + ".json"), rapport.enJson(), StandardCharsets.UTF_8);
            }
            System.out.print(rapport.enTexte());
            return 0;
        } catch (IOException | RuntimeException e) {
            System.err.println("ECHEC : " + e.getMessage());
            return 1;
        }
    }

    static Options lireOptions(String... args) {
        Path source = null;
        Path sortie = null;
        Path rapport = null;
        String classpath = null;
        boolean sansGarde = false;
        Map<String, String> prefixes = new TreeMap<>();
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--source" -> source = Path.of(valeur(args, ++i, "--source"));
                case "--sortie" -> sortie = Path.of(valeur(args, ++i, "--sortie"));
                case "--rapport" -> rapport = Path.of(valeur(args, ++i, "--rapport"));
                case "--classpath" -> classpath = valeur(args, ++i, "--classpath");
                case "--sans-garde" -> sansGarde = true;
                case "--prefixe" -> {
                    String[] paire = valeur(args, ++i, "--prefixe").split("=", 2);
                    if (paire.length != 2 || paire[0].isBlank() || paire[1].isBlank()) {
                        throw new Usage("--prefixe attend Classe=prefixe");
                    }
                    prefixes.put(paire[0], paire[1]);
                }
                default -> throw new Usage("option inconnue : " + args[i]);
            }
        }
        if (source == null || rapport == null || (sortie == null && !sansGarde)) {
            throw new Usage("--source, --rapport et (sauf avec --sans-garde) --sortie sont obligatoires");
        }
        if (!Files.isDirectory(source.resolve("src/main/java"))) {
            throw new Usage("pas de dossier src/main/java dans " + source);
        }
        return new Options(reel(source), sortie == null ? null : reel(sortie), reel(rapport), classpath, sansGarde,
                prefixes.isEmpty() ? RegleInstrumentation.PREFIXES : Map.copyOf(prefixes));
    }

    /**
     * Le chemin réel, liens symboliques résolus (sous macOS, /var est un lien vers
     * /private/var, et Spoon rend les chemins réels) ; pour un chemin qui n'existe pas
     * encore, celui de son plus proche parent existant, suivi du reste.
     */
    static Path reel(Path p) {
        Path absolu = p.toAbsolutePath().normalize();
        Path existant = absolu;
        while (existant != null && !Files.exists(existant)) {
            existant = existant.getParent();
        }
        if (existant == null) {
            return absolu;
        }
        try {
            return existant.toRealPath().resolve(existant.relativize(absolu)).normalize();
        } catch (IOException e) {
            return absolu;
        }
    }

    private static String valeur(String[] args, int i, String option) {
        if (i >= args.length) {
            throw new Usage(option + " attend une valeur");
        }
        return args[i];
    }

    /**
     * Refuse une sortie qui écraserait des sources : le module lui-même, ou l'un des
     * deux services, à côté de lui. Une sortie non vide est refusée aussi : on ne
     * mélange pas deux copies.
     */
    static void verifierSortie(Options o) {
        List<Path> interdits = new ArrayList<>();
        interdits.add(o.source());
        Path racine = o.source().getParent();
        if (racine != null) {
            MODULES_PROTEGES.forEach(m -> interdits.add(racine.resolve(m)));
        }
        List<Path> cibles = new ArrayList<>();
        cibles.add(o.rapport());
        if (o.sortie() != null) {
            cibles.add(o.sortie());
        }
        for (Path cible : cibles) {
            for (Path interdit : interdits) {
                if (cible.startsWith(interdit) || interdit.startsWith(cible)) {
                    throw new Usage("sortie refusée, elle toucherait " + interdit.getFileName() + "/ : " + cible);
                }
            }
        }
        if (o.sortie() != null && Files.isDirectory(o.sortie())) {
            try (Stream<Path> contenu = Files.list(o.sortie())) {
                if (contenu.findAny().isPresent()) {
                    throw new Usage("la sortie existe et n'est pas vide : " + o.sortie());
                }
            } catch (IOException e) {
                throw new Usage("sortie illisible : " + o.sortie());
            }
        }
    }

    /** Construit le modèle, décide, annote, puis écrit la copie (sauf --sans-garde). */
    static RapportInstrumentation transformer(Options o) throws IOException {
        Launcher launcher = lancer(o.source(), o.classpath());
        Environment env = launcher.getEnvironment();
        CtModel modele = launcher.getModel();

        RegleInstrumentation regle = new RegleInstrumentation(o.prefixes(), !o.sansGarde());
        RegleInstrumentation.Resultat resultat = regle.decider(modele);
        String projet = o.source().getFileName().toString();
        if (o.sansGarde()) {
            return new RapportInstrumentation(projet, true, resultat.decisions(), List.of(), "aucune");
        }

        ProcesseurWithSpan processeur = new ProcesseurWithSpan(resultat.aAnnoter());
        ProcessingManager gestionnaire = new QueueProcessingManager(launcher.getFactory());
        gestionnaire.addProcessor(processeur);
        gestionnaire.process(launcher.getFactory().Package().getRootPackage());

        copier(o.source(), o.sortie());
        List<String> reecrites = new ArrayList<>();
        for (CtCompilationUnit unite : processeur.unitesModifiees()) {
            Path fichier = reel(unite.getFile().toPath());
            Path relatif = o.source().relativize(fichier);
            String code = imprimer(env, unite);
            Files.writeString(o.sortie().resolve(relatif), code, StandardCharsets.UTF_8);
            reecrites.add(relatif.toString().replace(File.separatorChar, '/'));
        }
        String impression = "DefaultJavaPrettyPrinter, unité entière imprimée depuis le modèle";
        return new RapportInstrumentation(projet, false, resultat.decisions(), reecrites, impression);
    }

    /**
     * Lit le module et construit son modèle : Java 17, commentaires gardés, sans imports
     * automatiques. Tolérant : un type introuvable n'arrête pas la lecture ; avec un
     * classpath, les types des bibliothèques (Span, Tracer, Service) sont résolus pour de bon.
     */
    static Launcher lancer(Path module, String classpath) {
        Launcher launcher = new Launcher();
        launcher.addInputResource(module.resolve("src/main/java").toString());
        Environment env = launcher.getEnvironment();
        env.setComplianceLevel(17);
        env.setEncoding(StandardCharsets.UTF_8);
        env.setCommentEnabled(true);
        //  Imports automatiques : l'imprimante écrit les noms courts et range les imports.
        env.setAutoImports(true);
        env.setNoClasspath(true);
        if (classpath != null && !classpath.isBlank()) {
            String[] entrees = Arrays.stream(classpath.split(File.pathSeparator))
                    .filter(e -> !e.isBlank() && Files.exists(Path.of(e)))
                    .toArray(String[]::new);
            env.setSourceClasspath(entrees);
        }
        launcher.buildModel();
        return launcher;
    }

    /**
     * Imprime une unité entière depuis le modèle, avec l'imprimante standard de Spoon
     * (DefaultJavaPrettyPrinter, imports automatiques, commentaires du modèle).
     * C'est la même fonction qui imprime la copie et, dans la vérification, l'original.
     */
    static String imprimer(Environment env, CtCompilationUnit unite) {
        return env.createPrettyPrinter().printCompilationUnit(unite);
    }

    /** Copie octet pour octet du module, sans son dossier target. */
    static void copier(Path source, Path sortie) throws IOException {
        Path cible = source.resolve("target");
        Files.walkFileTree(source, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path dossier, BasicFileAttributes a) throws IOException {
                if (dossier.equals(cible)) {
                    return FileVisitResult.SKIP_SUBTREE;
                }
                Files.createDirectories(sortie.resolve(source.relativize(dossier)));
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path fichier, BasicFileAttributes a) throws IOException {
                Files.copy(fichier, sortie.resolve(source.relativize(fichier)),
                        StandardCopyOption.COPY_ATTRIBUTES, StandardCopyOption.REPLACE_EXISTING);
                return FileVisitResult.CONTINUE;
            }
        });
    }
}
