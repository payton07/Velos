package hai913i.tp3.parc.configuration;

import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import hai913i.tp3.parc.service.ServiceParc;
import io.opentelemetry.api.GlobalOpenTelemetry;
import io.opentelemetry.api.metrics.Meter;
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
 * <p>Le nom {@code hai913i.tp3.parc} identifie notre code dans Jaeger, à côté des
 * bibliothèques que l'agent instrumente ({@code io.opentelemetry.tomcat-10.0}...).</p>
 *
 * <p>Bonus D3 : le {@link Meter} suit la même règle que le traceur. Sans agent, il
 * n'enregistre rien ; avec l'agent, la jauge {@code parc.velos.disponibles} part
 * vers le Collector toutes les 5 s (scripts/lib.mjs).</p>
 */
@Configuration
public class ConfigurationTelemetrie {

    @Bean
    Tracer tracer() {
        return GlobalOpenTelemetry.getTracer("hai913i.tp3.parc", "1.0.0");
    }

    @Bean
    Meter meter() {
        return GlobalOpenTelemetry.meterBuilder("hai913i.tp3.parc")
                .setInstrumentationVersion("1.0.0")
                .build();
    }

    /**
     * Publie la valeur de départ de la jauge, une fois l'application prête.
     *
     * <p>{@code ApplicationReadyEvent} arrive après les {@code ApplicationRunner},
     * donc après {@link DonneesInitiales} : la base contient déjà le parc de départ,
     * et la jauge part de ce qu'elle contient.</p>
     */
    @Bean
    ApplicationListener<ApplicationReadyEvent> publierDisponibilitesInitiales(ServiceParc serviceParc) {
        return evenement -> serviceParc.publierDisponibilitesInitiales();
    }
}
