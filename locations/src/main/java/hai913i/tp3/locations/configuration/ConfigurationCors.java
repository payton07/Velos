package hai913i.tp3.locations.configuration;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * L'interface web est servie sur une autre origine que ce service,
 * et le navigateur donc exige une autorisation explicite.
 *
 * <p>La liste des en-têtes autorisés ne doit contenir que les origines
 * dont l'application fonctionnelle a besoin.</p>
 *
 * <p>Étape B3 : le navigateur ajoute l'en-tête <code>traceparent</code> à chaque
 * requête, pour que la trace du clic continue dans ce service. Il demande d'abord
 * la permission au contrôle préalable ; sans <code>traceparent</code> dans la
 * liste, Spring refuse ce contrôle (403) et la requête n'est pas envoyée. On
 * n'ajoute que lui : le navigateur n'envoie ni <code>tracestate</code>, ni
 * <code>baggage</code>.</p>
 */
@Configuration
public class ConfigurationCors implements WebMvcConfigurer {

    private final String origineFrontale;

    ConfigurationCors(@Value("${locations.origine-frontale}") String origineFrontale) {
        this.origineFrontale = origineFrontale;
    }

    @Override
    public void addCorsMappings(CorsRegistry registre) {
        registre.addMapping("/**")
                .allowedOrigins(origineFrontale)
                .allowedMethods("GET", "POST")
                .allowedHeaders("Content-Type", "traceparent");
    }
}