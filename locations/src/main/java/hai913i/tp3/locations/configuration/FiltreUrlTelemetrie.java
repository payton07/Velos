package hai913i.tp3.locations.configuration;

import java.io.IOException;
import java.util.regex.Pattern;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import io.opentelemetry.api.trace.Span;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * Ce que le span SERVER de l'agent garde du chemin et de la requête (étape C3).
 *
 * <p>L'agent recopie le chemin reçu dans {@code url.path}, tel quel. Une requête
 * hostile y fait donc entrer ce qu'elle veut : {@code /locations/a/../<mot de passe>}
 * ressortait en clair dans Jaeger, car {@code encodeURIComponent} ne code ni
 * {@code !} ni {@code -}. Et l'agent, s'il masque la valeur de {@code motDePasse}
 * dans {@code url.query}, en garde le nom.</p>
 *
 * <p>On garde le chemin quand il a la forme d'une route de {@code LocationsController},
 * avec une référence {@code L-} suivie de chiffres (le registre les écrit sur quatre
 * chiffres au moins). Sinon, on le remplace par {@code REDACTED} : un code de station
 * n'est jamais dans le chemin de ce service, il arrive dans le corps.
 * Aucune route n'a de paramètre d'URL : une {@code url.query} présente ne peut venir
 * que d'un appelant maladroit ou hostile, on la remplace donc entière, nom du
 * paramètre compris.</p>
 *
 * <p>Le span courant est celui que l'agent a ouvert pour la requête, avant tout
 * filtre. Le filtre passe en premier ({@link Ordered#HIGHEST_PRECEDENCE}) : le chemin
 * est corrigé même si un filtre suivant refuse la requête. Il ne touche jamais à la
 * requête ni à la réponse. Sans agent, le span courant est invalide et
 * {@code setAttribute} ne fait rien.</p>
 *
 * <p>C'est la première défense, pas la seule : Tomcat rejette en 400 certaines URL
 * ({@code %2F}, {@code %5C}, {@code %00}) avant tout filtre, alors que l'agent a déjà
 * ouvert le span. Le processeur {@code transform/confidentialite} du Collector
 * applique donc la même règle à tous les spans.</p>
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class FiltreUrlTelemetrie extends OncePerRequestFilter {

    /** Ce qui remplace un chemin ou une requête qu'on ne publie pas. */
    static final String MASQUE = "REDACTED";

    /** Les routes de {@code LocationsController}. */
    private static final Pattern ROUTES = Pattern.compile(
            "/stations|/locations(/L-[0-9]{4,9}(/(restitution|rapport))?)?");

    /** Le chemin tel qu'on accepte de le publier. */
    static String cheminPublie(String chemin) {
        return chemin != null && ROUTES.matcher(chemin).matches() ? chemin : MASQUE;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest requete, HttpServletResponse reponse,
                                    FilterChain suite) throws ServletException, IOException {
        Span span = Span.current();
        String chemin = requete.getRequestURI();
        if (!cheminPublie(chemin).equals(chemin)) {
            span.setAttribute("url.path", MASQUE);
        }
        if (requete.getQueryString() != null) {
            span.setAttribute("url.query", MASQUE);
        }
        suite.doFilter(requete, reponse);
    }
}
