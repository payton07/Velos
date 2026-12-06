package hai913i.tp3.spoon;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URISyntaxException;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import spoon.reflect.CtModel;

/**
 * La règle R-D1, cas par cas, sur le module d'essai (src/test/resources/essais/projet).
 * Le modèle est lu une seule fois ; la règle ne le modifie pas.
 */
class RegleInstrumentationTest {

    static final Map<String, String> PREFIXES_ESSAI = Map.of("ServiceEssai", "essai", "AbonnesEssai", "abonne");

    private static CtModel modele;
    private static Map<String, Decision> decisions;

    static Path projetEssai() {
        try {
            return Path.of(RegleInstrumentationTest.class.getResource("/essais/projet").toURI());
        } catch (URISyntaxException e) {
            throw new IllegalStateException(e);
        }
    }

    @BeforeAll
    static void lire() {
        modele = Instrumenteur.lancer(projetEssai(), System.getProperty("java.class.path")).getModel();
        decisions = new RegleInstrumentation(PREFIXES_ESSAI, true).decider(modele).decisions().stream()
                .collect(Collectors.toMap(Decision::cleDeTri, d -> d));
    }

    private static Decision d(String cle) {
        Decision decision = decisions.get(cle);
        if (decision == null) {
            throw new AssertionError("aucune décision pour " + cle + " ; décisions : " + decisions.keySet());
        }
        return decision;
    }

    private static void annotee(String cle, String nom) {
        assertEquals(nom, d(cle).nomSpan(), cle);
        assertNull(d(cle).raison(), cle);
    }

    private static void ecartee(String cle, Raison raison) {
        assertEquals(raison, d(cle).raison(), cle);
        assertNull(d(cle).nomSpan(), cle);
    }

    @Test
    void lesOperationsSimplesSontAnnoteesAvecUnNomMetier() {
        annotee("ServiceEssai#lister()", "essai.lister");
        annotee("ServiceEssai#compterElements(String)", "essai.compter_elements");
        annotee("AbonnesEssai#verifier(String, String)", "abonne.verifier");
        annotee("AbonnesEssai#connu(String)", "abonne.connu");
    }

    @Test
    void lesMethodesQuiNeSontPasDesOperationsSontEcartees() {
        ecartee("ServiceEssai#interne()", Raison.NON_PUBLIQUE);
        ecartee("ServiceEssai#chercher(String)", Raison.NON_PUBLIQUE);
        ecartee("ServiceEssai#utilitaire(String)", Raison.STATIQUE);
        ecartee("FauteEssai#code()", Raison.HORS_COMPOSANT);
    }

    @Test
    void uneClasseHorsDUnPaquetServiceNEstPasExaminee() {
        assertTrue(decisions.keySet().stream().noneMatch(k -> k.startsWith("Ailleurs#")));
        assertTrue(decisions.keySet().stream().noneMatch(k -> k.startsWith("Service#")));
    }

    @Test
    void unSpanDejaPresentEcarteLaMethode() {
        ecartee("ServiceEssai#deja()", Raison.DEJA_WITHSPAN);
        ecartee("ServiceEssai#explicite()", Raison.SPAN_EXPLICITE);
    }

    @Test
    void spanCourantDirectOuParUneMethodeDeLaClasse() {
        ecartee("ServiceEssai#evenement()", Raison.SPAN_COURANT);
        assertEquals("appelle Span.current()", d("ServiceEssai#evenement()").detail());
        ecartee("ServiceEssai#viaAide()", Raison.SPAN_COURANT);
        assertEquals("via aide()", d("ServiceEssai#viaAide()").detail());
        ecartee("ServiceEssai#viaReference(List)", Raison.SPAN_COURANT);
        assertEquals("via trace(String)", d("ServiceEssai#viaReference(List)").detail());
    }

    @Test
    void uneFauteQuiRecopieUnParametreEcarteLaMethode() {
        ecartee("ServiceEssai#direct(String)", Raison.FAUTE_RECOPIE_PARAMETRE);
        assertEquals("construit FauteEssai avec un paramètre", d("ServiceEssai#direct(String)").detail());
    }

    @Test
    void laFauteConstruiteDansUnLambdaCompte() {
        ecartee("ServiceEssai#lire(String)", Raison.FAUTE_RECOPIE_PARAMETRE);
        assertEquals("construit IllegalArgumentException avec un paramètre", d("ServiceEssai#lire(String)").detail());
    }

    @Test
    void passerSonParametreAUneMethodeEcarteeEstTransitif() {
        ecartee("ServiceEssai#rapport(String)", Raison.FAUTE_RECOPIE_PARAMETRE);
        assertEquals("via lire(String)", d("ServiceEssai#rapport(String)").detail());
    }

    @Test
    void lePointFixeTraversePlusieursNiveaux() {
        //  Dans l'ordre alphabétique, chaine* passe avant relais* : un seul tour ne suffit pas.
        ecartee("ServiceEssai#chaineCourant()", Raison.SPAN_COURANT);
        assertEquals("via relaisCourant()", d("ServiceEssai#chaineCourant()").detail());
        ecartee("ServiceEssai#chaineFaute(String)", Raison.FAUTE_RECOPIE_PARAMETRE);
        assertEquals("via relaisFaute(String)", d("ServiceEssai#chaineFaute(String)").detail());
    }

    @Test
    void sansParametreRecopieLaMethodeResteAnnotee() {
        //  Elle appelle lire, écartée, mais avec une constante : aucune saisie ne passe.
        annotee("ServiceEssai#lireFixe()", "essai.lire_fixe");
        //  Une exception au message fixe ne recopie rien.
        annotee("ServiceEssai#messageFixe(String)", "essai.message_fixe");
        //  Le paramètre d'un lambda n'est pas un paramètre de la méthode.
        annotee("ServiceEssai#parametreDeLambda(List)", "essai.parametre_de_lambda");
    }

    @Test
    void laRegleNaiveOublieLesDeuxGardes() {
        Map<String, Decision> naives = new RegleInstrumentation(PREFIXES_ESSAI, false).decider(modele).decisions()
                .stream().collect(Collectors.toMap(Decision::cleDeTri, x -> x));
        for (String cle : List.of("ServiceEssai#evenement()", "ServiceEssai#viaAide()", "ServiceEssai#lire(String)",
                "ServiceEssai#direct(String)", "ServiceEssai#rapport(String)")) {
            assertTrue(naives.get(cle).estAnnotee(), cle);
        }
        assertFalse(naives.get("ServiceEssai#explicite()").estAnnotee());
        assertFalse(naives.get("ServiceEssai#deja()").estAnnotee());
    }

    @Test
    void uneClasseCandidateSansPrefixeArreteLOutil() {
        IllegalStateException e = assertThrows(IllegalStateException.class,
                () -> new RegleInstrumentation(Map.of("ServiceEssai", "essai"), true).decider(modele));
        assertTrue(e.getMessage().contains("AbonnesEssai"), e.getMessage());
    }

    @Test
    void lesSignaturesNePortentQueDesTypes() {
        for (Decision decision : decisions.values()) {
            assertFalse(decision.signature().contains("motDePasse"), decision.signature());
            assertFalse(decision.signature().contains("courriel"), decision.signature());
            assertFalse(decision.detail().contains("code"), decision.detail());
        }
    }

    @Test
    void leNomDOperationEstEnSnakeCase() {
        assertEquals("publier_disponibilites_initiales", NomOperation.enSnakeCase("publierDisponibilitesInitiales"));
        assertEquals("lire_url_distante", NomOperation.enSnakeCase("lireURLDistante"));
        assertEquals("parc.stations", NomOperation.de("parc", "stations"));
        assertThrows(IllegalStateException.class, () -> NomOperation.de("parc", "lire2"));
    }
}
