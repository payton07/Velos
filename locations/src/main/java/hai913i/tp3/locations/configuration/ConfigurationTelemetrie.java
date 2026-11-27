package hai913i.tp3.locations.configuration;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.trace.Tracer;

/**
 * Le traceur du service (étape B2).
 *
 * <p>C'est le seul endroit du service qui aille chercher {@code GlobalOpenTelemetry}.
 * Le métier reçoit le {@link Tracer} par son constructeur, comme l'horloge ou le dépôt :
 * la dépendance reste visible, et un test peut lui passer un autre traceur.</p>
 *
 * <p>Quand l'agent est attaché, il installe son SDK derrière {@code GlobalOpenTelemetry}
 * et les spans partent vers le Collector. Sans agent, le traceur rendu n'émet rien :
 * le métier n'a besoin d'aucune condition, et son comportement ne change pas.</p>
 *
 * <p>Le nom {@code hai913i.tp3.locations} identifie notre code dans Jaeger, à côté des
 * bibliothèques que l'agent instrumente ({@code io.opentelemetry.tomcat-10.0}...).</p>
 */
@Configuration
public class ConfigurationTelemetrie {

    @Bean
    Tracer tracer() {
        return GlobalOpenTelemetry.getTracer("hai913i.tp3.locations", "1.0.0");
    }
}
