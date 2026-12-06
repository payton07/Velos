package hai913i.tp3.spoon;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * L'instrumenteur de bout en bout, sur le module d'essai : la copie, les annotations,
 * la vérification par le modèle, l'idempotence, le rapport.
 */
class InstrumenteurTest {

    private static final String SERVICE = "src/main/java/essai/service/ServiceEssai.java";
    private static final String ABONNES = "src/main/java/essai/service/AbonnesEssai.java";

    @TempDir
    Path tmp;

    private int instrumenter(Path source, Path sortie, Path rapport, String... enPlus) {
        List<String> args = new ArrayList<>(List.of("--source", source.toString(), "--sortie", sortie.toString(),
                "--rapport", rapport.toString(), "--classpath", System.getProperty("java.class.path"),
                "--prefixe", "ServiceEssai=essai", "--prefixe", "AbonnesEssai=abonne"));
        args.addAll(List.of(enPlus));
        return Instrumenteur.executer(args.toArray(String[]::new));
    }

    /** Le module d'essai recopié dans le dossier temporaire, sous le nom « projet ». */
    private Path source() throws IOException {
        Path source = tmp.resolve("modules/projet");
        Instrumenteur.copier(RegleInstrumentationTest.projetEssai(), source);
        return source;
    }

    private static List<Path> fichiers(Path racine) throws IOException {
        try (Stream<Path> s = Files.walk(racine)) {
            return s.filter(Files::isRegularFile).map(racine::relativize).sorted().toList();
        }
    }

    private int verifier(Path source, Path sortie) {
        return Instrumenteur.executer("--verifier", "--source", source.toString(), "--sortie", sortie.toString(),
                "--classpath", System.getProperty("java.class.path"),
                "--prefixe", "ServiceEssai=essai", "--prefixe", "AbonnesEssai=abonne");
    }

    private static int compter(String texte, String motif) {
        return texte.split(Pattern.quote(motif), -1).length - 1;
    }

    @Test
    void lesAnnotationsSontPoseesEtLImportEstUnique() throws IOException {
        Path source = source();
        Path sortie = tmp.resolve("sortie");
        assertEquals(0, instrumenter(source, sortie, tmp.resolve("rapport")));
        String service = Files.readString(sortie.resolve(SERVICE));
        for (String nom : List.of("essai.lister", "essai.compter_elements", "essai.lire_fixe", "essai.message_fixe",
                "essai.parametre_de_lambda", "essai.deja")) {
            assertEquals(1, compter(service, "@WithSpan(\"" + nom + "\")"), nom);
        }
        assertEquals(6, compter(service, "@WithSpan("), "aucune autre annotation");
        assertEquals(1, compter(service, "import io.opentelemetry.instrumentation.annotations.WithSpan;"));
        String abonnes = Files.readString(sortie.resolve(ABONNES));
        assertEquals(1, compter(abonnes, "import io.opentelemetry.instrumentation.annotations.WithSpan;"));
        assertEquals(2, compter(abonnes, "@WithSpan("));
        //  Aucun @SpanAttribute, nulle part, et surtout pas sur le mot de passe.
        assertFalse(abonnes.contains("@SpanAttribute") || service.contains("@SpanAttribute"));
        assertTrue(abonnes.contains("public boolean verifier(String courriel, String motDePasse)"), abonnes);
    }

    @Test
    void lesCommentairesDuModeleSontGardes() throws IOException {
        Path source = source();
        Path sortie = tmp.resolve("sortie");
        instrumenter(source, sortie, tmp.resolve("rapport"));
        String service = Files.readString(sortie.resolve(SERVICE));
        assertTrue(service.contains("Annotée : essai.lister."), service);
        assertTrue(service.contains("Annotée : essai.compter_elements (un commentaire de ligne, gardé)."));
        assertTrue(service.contains("Le service d'essai : une méthode par cas de la règle R-D1."));
        assertTrue(Files.readString(sortie.resolve(ABONNES)).contains("Aucun paramètre ne doit devenir un attribut de span."));
    }

    @Test
    void laVerificationParLeModeleAccepteLaCopie() throws IOException {
        Path source = source();
        Path sortie = tmp.resolve("sortie");
        instrumenter(source, sortie, tmp.resolve("rapport"));
        assertEquals(0, verifier(source, sortie));
        //  Une copie sans transformation n'a pas les annotations attendues.
        Path brute = tmp.resolve("brute");
        Instrumenteur.copier(source, brute);
        assertEquals(1, verifier(source, brute));
    }

    @Test
    void laVerificationRefuseUneModificationEnPlusDeLAnnotation() throws IOException {
        Path source = source();
        Path sortie = tmp.resolve("sortie");
        instrumenter(source, sortie, tmp.resolve("rapport"));
        Path service = sortie.resolve(SERVICE);
        String original = Files.readString(service);

        Files.writeString(service, original.replace("\"message fixe\"", "\"message change\""));
        assertEquals(1, verifier(source, sortie), "une constante changée");

        Files.writeString(service, original.replace("@WithSpan(\"essai.lister\")", "@WithSpan(\"essai.autre\")"));
        assertEquals(1, verifier(source, sortie), "un nom de span faux");

        Files.writeString(service, original.replace("    String interne() {", "    @WithSpan(\"essai.interne\")\n    String interne() {"));
        assertEquals(1, verifier(source, sortie), "une annotation en plus");

        Files.writeString(service, original);
        assertEquals(0, verifier(source, sortie));
        Path faute = sortie.resolve("src/main/java/essai/service/FauteEssai.java");
        Files.writeString(faute, Files.readString(faute) + "\n");
        assertEquals(1, verifier(source, sortie), "un fichier non réécrit modifié");
    }

    @Test
    void lesFichiersNonModifiesSontRecopiesOctetPourOctet() throws IOException {
        Path source = source();
        Files.createDirectories(source.resolve("target"));
        Files.writeString(source.resolve("target/a-ignorer.txt"), "construit");
        Path sortie = tmp.resolve("sortie");
        instrumenter(source, sortie, tmp.resolve("rapport"));
        List<Path> attendus = new ArrayList<>(fichiers(source));
        attendus.remove(Path.of("target/a-ignorer.txt"));
        assertEquals(attendus, fichiers(sortie), "même liste de fichiers, sans target/");
        for (Path f : attendus) {
            if (!f.toString().replace('\\', '/').equals(SERVICE) && !f.toString().replace('\\', '/').equals(ABONNES)) {
                assertArrayEquals(Files.readAllBytes(source.resolve(f)), Files.readAllBytes(sortie.resolve(f)),
                        f.toString());
            }
        }
    }

    @Test
    void uneSecondePasseNeChangeRienAuCaracterePres() throws IOException {
        Path source = source();
        Path premiere = tmp.resolve("passe1/projet");
        Path seconde = tmp.resolve("passe2/projet");
        assertEquals(0, instrumenter(source, premiere, tmp.resolve("rapport1")));
        assertEquals(0, instrumenter(premiere, seconde, tmp.resolve("rapport2")));
        assertEquals(fichiers(premiere), fichiers(seconde));
        for (Path f : fichiers(premiere)) {
            assertArrayEquals(Files.readAllBytes(premiere.resolve(f)), Files.readAllBytes(seconde.resolve(f)),
                    f.toString());
        }
        String rapport2 = Files.readString(tmp.resolve("rapport2.txt"));
        assertTrue(rapport2.contains("Unités réécrites : aucune"), rapport2);
        assertFalse(rapport2.contains("ANNOTEE"), rapport2);
    }

    @Test
    void leRapportEstStableEtNeContientNiNomDeParametreNiChemin() throws IOException {
        Path source = source();
        instrumenter(source, tmp.resolve("s1"), tmp.resolve("r1"));
        instrumenter(source, tmp.resolve("s2"), tmp.resolve("r2"));
        for (String ext : List.of(".txt", ".json")) {
            String r = Files.readString(tmp.resolve("r1" + ext));
            assertEquals(r, Files.readString(tmp.resolve("r2" + ext)), "deux passes, même rapport");
            assertFalse(r.contains("motDePasse"), ext);
            assertFalse(r.contains("courriel"), ext);
            assertFalse(r.contains(tmp.toString()), ext);
            assertFalse(r.contains("Spoon inconnue") || r.contains("\"spoon\": \"inconnue\""), ext);
        }
        String json = Files.readString(tmp.resolve("r1.json"));
        assertTrue(json.contains("\"annotees\": 7"), json);
        assertTrue(json.contains("{\"classe\": \"ServiceEssai\", \"signature\": \"rapport(String)\", \"decision\": "
                + "\"ecartee\", \"nomSpan\": null, \"raison\": \"FAUTE_RECOPIE_PARAMETRE\", \"detail\": "
                + "\"via lire(String)\"}"), json);
    }

    @Test
    void laRegleNaiveNEcritQueSonRapport() throws IOException {
        Path source = source();
        int code = Instrumenteur.executer("--sans-garde", "--source", source.toString(),
                "--rapport", tmp.resolve("naif").toString(), "--classpath", System.getProperty("java.class.path"),
                "--prefixe", "ServiceEssai=essai", "--prefixe", "AbonnesEssai=abonne");
        assertEquals(0, code);
        String naif = Files.readString(tmp.resolve("naif.txt"));
        assertTrue(naif.contains("règle naïve"));
        assertTrue(naif.contains("15 annotée(s)"), naif);
        assertFalse(Files.exists(tmp.resolve("naif.json")));
    }

    @Test
    void uneSortieDansUnServiceOuDansLaSourceEstRefusee() throws IOException {
        Path source = source();
        Files.createDirectories(tmp.resolve("modules/parc"));
        assertEquals(2, instrumenter(source, tmp.resolve("modules/parc/copie"), tmp.resolve("rapport")));
        assertEquals(2, instrumenter(source, tmp.resolve("modules/locations"), tmp.resolve("rapport")));
        assertEquals(2, instrumenter(source, source.resolve("copie"), tmp.resolve("rapport")));
        assertEquals(2, instrumenter(source, tmp.resolve("sortie"), source.resolve("rapport")));
        assertFalse(Files.exists(tmp.resolve("modules/parc/copie")));
    }

    @Test
    void uneSortieNonVideEstRefusee() throws IOException {
        Path source = source();
        Path sortie = tmp.resolve("sortie");
        Files.createDirectories(sortie);
        Files.writeString(sortie.resolve("deja.txt"), "x");
        assertEquals(2, instrumenter(source, sortie, tmp.resolve("rapport")));
    }
}
