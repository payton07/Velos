package hai913i.tp3.locations.parc;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;

import com.sun.net.httpserver.HttpServer;

/**
 * La traduction des réponses du parc en fautes du métier (étape A2).
 *
 * <p>On distingue désormais, parmi les {@link ParcIndisponible}, un parc qui ne
 * répond pas ({@link ParcInjoignable}) et un parc qui répond anormalement
 * ({@link ParcReponseAnormale}). Un petit serveur HTTP du JDK joue le parc.</p>
 */
class ClientParcHttpTest {

    private HttpServer serveur;

    @AfterEach
    void arreter() {
        if (serveur != null) {
            serveur.stop(0);
        }
    }

    /** Démarre un faux parc qui répond toujours le même statut et le même corps. */
    private ClientParcHttp parcQuiRepond(int statut, String corps) throws IOException {
        return parcQuiRepond(statut, "application/json", corps);
    }

    private ClientParcHttp parcQuiRepond(int statut, String type, String corps) throws IOException {
        serveur = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        serveur.createContext("/", echange -> {
            byte[] octets = corps.getBytes(StandardCharsets.UTF_8);
            echange.getResponseHeaders().add("Content-Type", type);
            echange.sendResponseHeaders(statut, octets.length == 0 ? -1 : octets.length);
            if (octets.length > 0) {
                try (OutputStream sortie = echange.getResponseBody()) {
                    sortie.write(octets);
                }
            }
            echange.close();
        });
        serveur.start();
        return client("http://127.0.0.1:" + serveur.getAddress().getPort());
    }

    private static ClientParcHttp client(String url) {
        RestClient rest = RestClient.builder()
                .requestFactory(new JdkClientHttpRequestFactory())
                .baseUrl(url).build();
        return new ClientParcHttp(rest, url);
    }

    @Test
    void un_parc_arrete_leve_parc_injoignable_qui_reste_une_indisponibilite() throws IOException {
        int portFerme;
        try (ServerSocket s = new ServerSocket(0)) {
            portFerme = s.getLocalPort();
        }
        ClientParcHttp parc = client("http://127.0.0.1:" + portFerme);

        assertThatThrownBy(() -> parc.retirer("ST-COMEDIE"))
                .isInstanceOf(ParcInjoignable.class)
                .isInstanceOf(ParcIndisponible.class)
                .hasCauseInstanceOf(org.springframework.web.client.ResourceAccessException.class);
    }

    @Test
    void une_page_html_d_erreur_leve_parc_reponse_anormale_et_non_une_erreur_500()
            throws IOException {
        //  Étape A3 : un corps qui n'est pas un ProblemDetail faisait échouer la
        //  lecture du détail, d'où un 500 et une pile en ERROR au lieu d'un 503.
        ClientParcHttp parc = parcQuiRepond(400, "text/html", "<html><body>400</body></html>");

        assertThatThrownBy(() -> parc.retirer("ST-COMEDIE"))
                .isInstanceOf(ParcReponseAnormale.class)
                .hasMessageContaining("400");
    }

    @Test
    void une_reponse_500_leve_parc_reponse_anormale() throws IOException {
        ClientParcHttp parc = parcQuiRepond(500, "{\"status\":500,\"detail\":\"erreur\"}");

        assertThatThrownBy(() -> parc.retirer("ST-COMEDIE"))
                .isInstanceOf(ParcReponseAnormale.class)
                .isInstanceOf(ParcIndisponible.class);
    }

    @Test
    void un_corps_vide_leve_parc_reponse_anormale() throws IOException {
        ClientParcHttp parc = parcQuiRepond(200, "");

        assertThatThrownBy(() -> parc.retirer("ST-COMEDIE"))
                .isInstanceOf(ParcReponseAnormale.class);
    }

    @Test
    void une_station_hors_service_reste_une_simple_indisponibilite() throws IOException {
        ClientParcHttp parc = parcQuiRepond(503,
                "{\"status\":503,\"detail\":\"station hors service : ST-PEYROU\"}");

        assertThatThrownBy(() -> parc.retirer("ST-PEYROU"))
                .isExactlyInstanceOf(ParcIndisponible.class)
                .hasMessage("station hors service : ST-PEYROU");
    }

    @Test
    void un_refus_409_reste_un_mouvement_refuse() throws IOException {
        ClientParcHttp parc = parcQuiRepond(409,
                "{\"status\":409,\"detail\":\"aucun vélo disponible à la station ST-GARE\"}");

        assertThatThrownBy(() -> parc.retirer("ST-GARE"))
                .isInstanceOf(MouvementRefuse.class);
    }
}
