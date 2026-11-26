package hai913i.tp3.locations.api;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.ConnectException;

import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import hai913i.tp3.locations.parc.ParcIndisponible;
import hai913i.tp3.locations.parc.ParcInjoignable;
import hai913i.tp3.locations.parc.ParcReponseAnormale;

/**
 * Les deux sous-classes ajoutées en A2 ne changent pas le comportement HTTP :
 * {@link GestionErreurs} les traduit toujours en 503, comme {@link ParcIndisponible}.
 */
class GestionErreursTest {

    /** Un contrôleur minimal qui lève la faute demandée. */
    @org.springframework.web.bind.annotation.RestController
    static class Leveur {
        @org.springframework.web.bind.annotation.PostMapping("/injoignable")
        void injoignable() {
            throw new ParcInjoignable("service du parc injoignable", new ConnectException());
        }

        @org.springframework.web.bind.annotation.PostMapping("/anormale")
        void anormale() {
            throw new ParcReponseAnormale("le service du parc a répondu 500 : erreur");
        }

        @org.springframework.web.bind.annotation.PostMapping("/indisponible")
        void indisponible() {
            throw new ParcIndisponible("station hors service : ST-PEYROU");
        }
    }

    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(new Leveur())
            .setControllerAdvice(new GestionErreurs()).build();

    @Test
    void un_parc_injoignable_donne_toujours_503() throws Exception {
        mvc.perform(post("/injoignable").contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isServiceUnavailable());
    }

    @Test
    void une_reponse_anormale_du_parc_donne_toujours_503() throws Exception {
        mvc.perform(post("/anormale").contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isServiceUnavailable());
    }

    @Test
    void une_station_hors_service_donne_toujours_503() throws Exception {
        mvc.perform(post("/indisponible").contentType(MediaType.APPLICATION_JSON))
                .andExpect(status().isServiceUnavailable());
    }
}
