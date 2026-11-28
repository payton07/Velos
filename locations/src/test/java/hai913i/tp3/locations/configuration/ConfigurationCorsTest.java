package hai913i.tp3.locations.configuration;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

/**
 * Le contrôle préalable du navigateur admet <code>traceparent</code> (étape B3).
 *
 * <p>On démarre le vrai serveur et on envoie le contrôle préalable tel que le
 * navigateur l'envoie : une requête <code>OPTIONS</code> avec l'origine, la
 * méthode voulue et les en-têtes qu'il veut ajouter. L'origine du frontal peut
 * envoyer <code>traceparent</code>, et rien de plus ; une autre origine n'obtient
 * rien.</p>
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ConfigurationCorsTest {

    @LocalServerPort
    private int port;

    private final HttpClient http = HttpClient.newHttpClient();

    @ParameterizedTest(name = "{0} {1} [{2}] donne {3}")
    @CsvSource(delimiter = '|', textBlock = """
        http://localhost:4200 | GET  | traceparent              | 200
        http://localhost:4200 | POST | content-type,traceparent | 200
        http://localhost:4200 | GET  | tracestate               | 403
        http://localhost:9999 | GET  | traceparent              | 403
        """)
    void le_controle_prealable_admet_traceparent_pour_le_frontal_seul(
            String origine, String methode, String entetes, int attendu)
            throws IOException, InterruptedException {
        HttpRequest requete = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/locations"))
                .header("Origin", origine)
                .header("Access-Control-Request-Method", methode)
                .header("Access-Control-Request-Headers", entetes)
                .method("OPTIONS", HttpRequest.BodyPublishers.noBody())
                .build();

        HttpResponse<String> reponse = http.send(requete, HttpResponse.BodyHandlers.ofString());

        assertThat(reponse.statusCode()).isEqualTo(attendu);
        if (attendu == 200) {
            assertThat(reponse.headers().firstValue("Access-Control-Allow-Origin")).contains(origine);
            assertThat(reponse.headers().firstValue("Access-Control-Allow-Headers").orElse(""))
                    .containsIgnoringCase("traceparent");
        }
    }
}
