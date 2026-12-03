package hai913i.tp3.locations.configuration;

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
        for (String chemin : List.of("/stations", "/locations", "/locations/L-0001",
                "/locations/L-0001/restitution", "/locations/L-0012/rapport",
                "/locations/L-9999")) {
            OTEL.clearSpans();
            SpanData span = filtrer(requete("POST", chemin), new MockFilterChain());
            assertThat(span).hasAttribute(CHEMIN, chemin);
            assertThat(span.getAttributes().get(REQUETE)).isNull();
        }
    }

    @Test
    void une_reference_a_cinq_chiffres_est_conservee() throws Exception {
        //  Le registre écrit L-%04d : passé L-9999, la référence prend un cinquième chiffre.
        for (String chemin : List.of("/locations/L-10000", "/locations/L-10000/restitution",
                "/locations/L-10000/rapport")) {
            OTEL.clearSpans();
            SpanData span = filtrer(requete("GET", chemin), new MockFilterChain());
            assertThat(span).hasAttribute(CHEMIN, chemin);
        }
    }

    @Test
    void un_chemin_qui_porte_le_secret_est_remplace() throws Exception {
        SpanData span = filtrer(requete("GET", "/locations/a/../" + SECRET),
                                new MockFilterChain());
        assertThat(span).hasAttribute(CHEMIN, "REDACTED");
        assertThat(span.getAttributes().toString()).doesNotContain(SECRET).doesNotContain("Zx9");
    }

    @Test
    void un_chemin_avec_point_point_ou_une_adresse_est_remplace() throws Exception {
        for (String chemin : List.of("/locations/a/../L-0001", "/locations/L-0001!",
                "/locations/camille.rey%40etu.umontpellier.fr", "/locations/l-0001",
                "/locations/L-0001/rapport/en-plus", "/stations/ST-GARE")) {
            OTEL.clearSpans();
            SpanData span = filtrer(requete("GET", chemin), new MockFilterChain());
            assertThat(span).hasAttribute(CHEMIN, "REDACTED");
        }
    }

    @Test
    void une_requete_presente_est_remplacee_entiere() throws Exception {
        MockHttpServletRequest requete = requete("POST", "/locations");
        requete.setQueryString("motDePasse=REDACTED");
        SpanData span = filtrer(requete, new MockFilterChain());
        assertThat(span).hasAttribute(REQUETE, "REDACTED");
        assertThat(span).hasAttribute(CHEMIN, "/locations");
    }

    @Test
    void la_requete_et_la_reponse_ne_changent_pas() throws Exception {
        //  Une servlet qui répond 404 avec un corps : le filtre doit la laisser faire.
        HttpServlet servlet = new HttpServlet() {
            @Override
            protected void service(HttpServletRequest req, HttpServletResponse rep)
                    throws java.io.IOException {
                rep.setStatus(404);
                rep.getWriter().write("location introuvable : " + req.getRequestURI());
            }
        };
        MockHttpServletRequest requete = requete("GET", "/locations/a/../" + SECRET);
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
        assertThat(requete.getRequestURI()).isEqualTo("/locations/a/../" + SECRET);
        assertThat(reponse.getStatus()).isEqualTo(404);
        assertThat(reponse.getContentAsString())
                .isEqualTo("location introuvable : /locations/a/../" + SECRET);
    }

    @Test
    void sans_span_courant_le_filtre_ne_fait_rien_de_plus() throws Exception {
        MockFilterChain suite = new MockFilterChain();
        MockHttpServletRequest requete = requete("GET", "/locations/" + SECRET);
        new FiltreUrlTelemetrie().doFilter(requete, new MockHttpServletResponse(), suite);
        assertThat(suite.getRequest()).isSameAs(requete);
        assertThat(OTEL.getSpans()).isEmpty();
    }
}
