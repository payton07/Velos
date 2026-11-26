package hai913i.tp3.locations.api;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.slf4j.LoggerFactory;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;

/**
 * Une requête refusée ne fait rien sortir (étape A3).
 *
 * <p>Avant A3, Spring journalisait en WARN chaque requête refusée avec ce qu'elle
 * contenait : la valeur rejetée par la validation, le passage fautif d'un JSON
 * mal formé, un en-tête ou une méthode. Un mot de passe tapé dans le champ de
 * l'adresse ressortait ainsi en clair.</p>
 *
 * <p>On démarre le vrai serveur et on envoie des requêtes hostiles brutes. Pour
 * chacune : le statut attendu, AUCUNE ligne journalisée (le journaliseur racine
 * est écouté, donc rien ne peut passer à côté), et une réponse qui ne recopie ni
 * le mot de passe, ni l'adresse. Aucune de ces requêtes n'atteint le parc.</p>
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ConfidentialiteRequetesTest {

    private static final String SECRET = "Zx9!Vole-Tandem";
    private static final String ADRESSE = "camille.rey@etu.umontpellier.fr";

    @LocalServerPort
    private int port;

    private final HttpClient http = HttpClient.newHttpClient();
    private final Logger racine = (Logger) LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME);
    private final ListAppender<ILoggingEvent> capture = new ListAppender<>();

    //  Branché après le démarrage du contexte : Spring réinitialise logback en démarrant.
    @BeforeEach
    void brancher() {
        capture.start();
        racine.addAppender(capture);
    }

    @AfterEach
    void debrancher() {
        racine.detachAppender(capture);
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', textBlock = """
        adresse mal formée        | POST | /locations | application/json | {"codeStation":"ST-COMEDIE","courriel":"camille.rey etu.umontpellier.fr","motDePasse":"Zx9!Vole-Tandem"} | 400
        mot de passe en adresse   | POST | /locations | application/json | {"codeStation":"ST-COMEDIE","courriel":"Zx9!Vole-Tandem","motDePasse":"x"}                               | 400
        secret en code de station | POST | /locations | application/json | {"codeStation":"Zx9!Vole-Tandem","courriel":"camille.rey@etu.umontpellier.fr","motDePasse":"x"}         | 400
        adresse en code (rendu)   | POST | /locations/L-0001/restitution | application/json | {"codeStation":"camille.rey@etu.umontpellier.fr"}                             | 400
        JSON mal formé            | POST | /locations | application/json | {"codeStation":"ST-COMEDIE","courriel":"camille.rey@etu.umontpellier.fr","motDePasse":Zx9VoleTandem}    | 400
        JSON tronqué              | POST | /locations | application/json | {"codeStation":"ST-COMEDIE","courriel":"camille.rey@etu.umontpellier.fr","motDePasse":"Zx9!Vole-Tan    | 400
        type faux                 | POST | /locations | application/json | {"codeStation":"ST-COMEDIE","courriel":"camille.rey@etu.umontpellier.fr","motDePasse":["Zx9!Vole-Tandem"]} | 400
        type de contenu piégé     | POST | /locations | application/Zx9VoleTandem | {}                                                                                                      | 415
        méthode inconnue          | ZX9VOLETANDEM | /locations | application/json | {}                                                                                                    | 405
        """)
    void une_requete_hostile_est_refusee_sans_rien_journaliser(
            String cas, String methode, String chemin, String type, String corps, int attendu)
            throws IOException, InterruptedException {
        HttpRequest requete = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + chemin))
                .header("Content-Type", type)
                .method(methode, HttpRequest.BodyPublishers.ofString(corps))
                .build();

        HttpResponse<String> reponse = http.send(requete, HttpResponse.BodyHandlers.ofString());

        assertThat(reponse.statusCode()).as(cas).isEqualTo(attendu);
        assertThat(reponse.body()).as(cas).doesNotContain("Zx9", "Tandem", "camille", "umontpellier");
        assertThat(capture.list).as(cas).extracting(ILoggingEvent::getFormattedMessage).isEmpty();
    }

    @ParameterizedTest(name = "{0}")
    @CsvSource(delimiter = '|', textBlock = """
        un champ        | {"codeStation":"ST-COMEDIE","courriel":"Zx9!Vole-Tandem","motDePasse":"x"} | requête invalide : courriel
        plusieurs champs | {}                                                                        | requête invalide : codeStation, courriel, motDePasse
        """)
    void le_detail_nomme_les_champs_sans_leurs_valeurs(String cas, String corps, String detail)
            throws IOException, InterruptedException {
        HttpRequest requete = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/locations"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(corps))
                .build();

        HttpResponse<String> reponse = http.send(requete, HttpResponse.BodyHandlers.ofString());

        assertThat(reponse.statusCode()).isEqualTo(400);
        assertThat(reponse.body()).contains("\"detail\":\"" + detail + "\"")
                .doesNotContain(SECRET).doesNotContain(ADRESSE);
    }
}
