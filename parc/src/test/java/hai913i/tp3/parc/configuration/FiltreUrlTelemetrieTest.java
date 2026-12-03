package hai913i.tp3.parc.configuration;

import static io.opentelemetry.sdk.testing.assertj.OpenTelemetryAssertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.RegisterExtension;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import io.opentelemetry.api.common.AttributeKey;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.SpanKind;
import io.opentelemetry.context.Scope;
import io.opentelemetry.sdk.testing.junit5.OpenTelemetryExtension;
import io.opentelemetry.sdk.trace.data.SpanData;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Le filtre qui masque un chemin ou une requête non conformes sur le span SERVER
 * (étape C3).
 *
 * <p>Sans Spring et sans agent : on joue le rôle de l'agent en ouvrant un span SERVER
 * qui porte déjà {@code url.path} (et {@code url.query}), on le rend courant, puis on
 * fait passer une requête simulée dans le filtre.</p>
 */
class FiltreUrlTelemetrieTest {

    @RegisterExtension
    static final OpenTelemetryExtension OTEL = OpenTelemetryExtension.create();

    private static final AttributeKey<String> CHEMIN = AttributeKey.stringKey("url.path");
    private static final AttributeKey<String> REQUETE = AttributeKey.stringKey("url.query");
    private static final String SECRET = "Zx9" + "!" + "Vole-Tandem";

    /** Fait passer la requête dans le filtre, sous un span SERVER, et rend ce span. */
    private SpanData filtrer(MockHttpServletRequest requete, MockFilterChain suite) throws Exception {
        var constructeur = OTEL.getOpenTelemetry().getTracer("test")
                //  Comme l'agent : le nom du span vient de la méthode (et de la route), jamais du chemin.
                .spanBuilder(requete.getMethod())
                .setSpanKind(SpanKind.SERVER)
                .setAttribute(CHEMIN, requete.getRequestURI());
        if (requete.getQueryString() != null) {
            constructeur.setAttribute(REQUETE, requete.getQueryString());
        }
        Span span = constructeur.startSpan();
        try (Scope portee = span.makeCurrent()) {
            new FiltreUrlTelemetrie().doFilter(requete, new MockHttpServletResponse(), suite);
        } finally {
            span.end();
        }
        List<SpanData> spans = OTEL.getSpans();
        assertThat(spans).hasSize(1);
        return spans.get(0);
    }

    private static MockHttpServletRequest requete(String methode, String chemin) {
        return new MockHttpServletRequest(methode, chemin);
    }

    @Test
    void un_chemin_conforme_est_conserve() throws Exception {
        for (String chemin : List.of("/stations", "/stations/ST-COMEDIE",
                "/stations/ST-COMEDIE/retrait", "/stations/ST-ARCEAUX/depot",
                "/stations/ST-MOSSON/indice-rotation", "/stations/ST-AILLEURS/retrait")) {
            OTEL.clearSpans();
            SpanData span = filtrer(requete("POST", chemin), new MockFilterChain());
            assertThat(span).hasAttribute(CHEMIN, chemin);
            assertThat(span.getAttributes().get(REQUETE)).isNull();
        }
    }

    @Test
    void un_chemin_qui_porte_le_secret_est_remplace() throws Exception {
        SpanData span = filtrer(requete("POST", "/stations/" + SECRET + "/retrait"),
                                new MockFilterChain());
        assertThat(span).hasAttribute(CHEMIN, "REDACTED");
        assertThat(span.getAttributes().toString()).doesNotContain(SECRET).doesNotContain("Zx9");
    }

    @Test
    void un_chemin_avec_point_point_ou_une_adresse_est_remplace() throws Exception {
        for (String chemin : List.of("/stations/a/../ST-GARE", "/stations/ST-GARE!",
                "/stations/camille.rey%40etu.umontpellier.fr", "/stations/st-gare",
                "/stations/ST-GARE/retrait/en-plus")) {
            OTEL.clearSpans();
            SpanData span = filtrer(requete("GET", chemin), new MockFilterChain());
            assertThat(span).hasAttribute(CHEMIN, "REDACTED");
        }
    }

    @Test
    void une_requete_presente_est_remplacee_entiere() throws Exception {
        MockHttpServletRequest requete = requete("GET", "/stations");
        requete.setQueryString("motDePasse=REDACTED");
        SpanData span = filtrer(requete, new MockFilterChain());
        assertThat(span).hasAttribute(REQUETE, "REDACTED");
        assertThat(span).hasAttribute(CHEMIN, "/stations");
    }

    @Test
    void la_requete_et_la_reponse_ne_changent_pas() throws Exception {
        //  Une servlet qui répond 404 avec un corps : le filtre doit la laisser faire.
        HttpServlet servlet = new HttpServlet() {
            @Override
            protected void service(HttpServletRequest req, HttpServletResponse rep)
                    throws java.io.IOException {
                rep.setStatus(404);
                rep.getWriter().write("station introuvable : " + req.getRequestURI());
            }
        };
        MockHttpServletRequest requete = requete("POST", "/stations/" + SECRET + "/retrait");
        MockHttpServletResponse reponse = new MockHttpServletResponse();
        MockFilterChain suite = new MockFilterChain(servlet);
        Span span = OTEL.getOpenTelemetry().getTracer("test").spanBuilder("serveur").startSpan();
        try (Scope portee = span.makeCurrent()) {
            new FiltreUrlTelemetrie().doFilter(requete, reponse, suite);
        } finally {
            span.end();
        }
        assertThat(suite.getRequest()).isSameAs(requete);
        assertThat(suite.getResponse()).isSameAs(reponse);
        assertThat(requete.getRequestURI()).isEqualTo("/stations/" + SECRET + "/retrait");
        assertThat(reponse.getStatus()).isEqualTo(404);
        assertThat(reponse.getContentAsString())
                .isEqualTo("station introuvable : /stations/" + SECRET + "/retrait");
    }

    @Test
    void sans_span_courant_le_filtre_ne_fait_rien_de_plus() throws Exception {
        MockFilterChain suite = new MockFilterChain();
        MockHttpServletRequest requete = requete("GET", "/stations/" + SECRET);
        new FiltreUrlTelemetrie().doFilter(requete, new MockHttpServletResponse(), suite);
        assertThat(suite.getRequest()).isSameAs(requete);
        assertThat(OTEL.getSpans()).isEmpty();
    }
}
