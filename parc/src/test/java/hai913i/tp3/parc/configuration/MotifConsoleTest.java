package hai913i.tp3.parc.configuration;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.Properties;

import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.slf4j.event.KeyValuePair;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.PatternLayout;
import ch.qos.logback.classic.spi.LoggingEvent;

/**
 * Le motif de la console imprime le TraceId et le SpanId quand l'agent les fournit (étape B4).
 *
 * <p>On lit le motif dans le vrai <code>application.properties</code>, sans démarrer
 * Spring, et on met en forme avec Logback un événement du journal du métier. L'agent
 * dépose <code>trace_id</code> et <code>span_id</code> dans le MDC : on simule ce dépôt
 * en remplissant le MDC de l'événement. Sans agent, le MDC est vide, et la ligne ne
 * doit porter ni <code>trace_id=</code> vide ni valeur inventée.</p>
 */
class MotifConsoleTest {

    private static final String TRACE_ID = "7c1e19e56c869915e1536c9e9965c862";
    private static final String SPAN_ID = "4664ff4896c4d093";

    /** La valeur de logging.pattern.console, telle que Spring la lit. */
    private static String motif() throws IOException {
        Properties proprietes = new Properties();
        try (InputStream in = MotifConsoleTest.class.getResourceAsStream("/application.properties")) {
            proprietes.load(in);
        }
        return proprietes.getProperty("logging.pattern.console");
    }

    /** Une ligne de console pour l'événement parc.mouvement_refuse, avec ce MDC. */
    private static String ligne(Map<String, String> mdc) throws IOException {
        LoggerContext contexte = (LoggerContext) LoggerFactory.getILoggerFactory();
        PatternLayout motif = new PatternLayout();
        motif.setContext(contexte);
        motif.setPattern(motif());
        motif.start();
        LoggingEvent evenement = new LoggingEvent(MotifConsoleTest.class.getName(),
                contexte.getLogger("hai913i.tp3.parc.service.ServiceParc"), Level.WARN,
                "parc.mouvement_refuse", null, null);
        evenement.addKeyValuePair(new KeyValuePair("parc.station", "ST-GARE"));
        evenement.setMDCPropertyMap(mdc);
        return motif.doLayout(evenement);
    }

    @Test
    void avec_agent_la_ligne_se_termine_par_trace_id_et_span_id() throws IOException {
        String ligne = ligne(Map.of("trace_id", TRACE_ID, "span_id", SPAN_ID, "trace_flags", "01"));

        assertThat(ligne).endsWith("parc.mouvement_refuse parc.station=\"ST-GARE\""
                + " trace_id=" + TRACE_ID + " span_id=" + SPAN_ID + System.lineSeparator());
        //  Le drapeau d'échantillonnage reste dans le fichier JSON : on ne l'imprime pas.
        assertThat(ligne).doesNotContain("trace_flags");
    }

    @Test
    void sans_agent_la_ligne_ne_porte_aucun_identifiant() throws IOException {
        String ligne = ligne(Map.of());

        assertThat(ligne).endsWith("parc.mouvement_refuse parc.station=\"ST-GARE\"" + System.lineSeparator())
                .doesNotContain("trace_id")
                .doesNotContain("span_id");
    }
}
