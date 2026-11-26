package hai913i.tp3.locations.api;

import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.validation.FieldError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import hai913i.tp3.locations.parc.MouvementRefuse;
import hai913i.tp3.locations.parc.ParcIndisponible;
import hai913i.tp3.locations.parc.StationInconnue;
import hai913i.tp3.locations.service.AbonneRefuse;
import hai913i.tp3.locations.service.LocationDejaCloturee;
import hai913i.tp3.locations.service.LocationIntrouvable;

/**
 * Le seul endroit du service qui traduise une faute du métier en réponse
 * HTTP au format {@code ProblemDetail} de la RFC 9457.
 *
 * <p>Un refus du parc reste un conflit (409), tandis qu'une indisponibilité du
 * parc devient une indisponibilité de ce service (503).
 * Un appelant qui ne verrait qu'un code 500
 * ne saurait pas lequel des deux services est en cause.</p>
 */
@RestControllerAdvice
public class GestionErreurs {

    @ExceptionHandler({LocationIntrouvable.class, StationInconnue.class})
    public ProblemDetail introuvable(RuntimeException faute) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.NOT_FOUND, faute.getMessage());
    }

    @ExceptionHandler({LocationDejaCloturee.class, MouvementRefuse.class})
    public ProblemDetail conflit(RuntimeException faute) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.CONFLICT, faute.getMessage());
    }

    @ExceptionHandler(AbonneRefuse.class)
    public ProblemDetail refuse(AbonneRefuse faute) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.UNAUTHORIZED, faute.getMessage());
    }

    /**
     * Une demande qui ne respecte pas les contraintes de sa vue (étape A3).
     *
     * <p>On répond avec les seuls NOMS des champs en cause, jamais leurs valeurs.
     * En traitant la faute ici, on empêche aussi Spring de la journaliser en WARN
     * avec la valeur refusée (un mot de passe tapé dans le champ de l'adresse
     * ressortait ainsi en clair). On ne journalise rien nous-mêmes : le span SERVER
     * de l'agent porte déjà le 400.</p>
     */
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ProblemDetail invalide(MethodArgumentNotValidException faute) {
        String champs = faute.getBindingResult().getFieldErrors().stream()
                .map(FieldError::getField).distinct().sorted()
                .collect(Collectors.joining(", "));
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST,
                                                "requête invalide : " + champs);
    }

    /**
     * Un corps illisible : JSON mal formé, tronqué, ou d'un mauvais type.
     *
     * <p>Le message de l'analyseur recopie le passage fautif du corps, qui peut être
     * le mot de passe : on ne le renvoie pas et on ne le journalise pas.</p>
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ProblemDetail illisible(HttpMessageNotReadableException faute) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.BAD_REQUEST, "requête invalide");
    }

    @ExceptionHandler(ParcIndisponible.class)
    public ProblemDetail indisponible(ParcIndisponible faute) {
        return ProblemDetail.forStatusAndDetail(HttpStatus.SERVICE_UNAVAILABLE,
                                                faute.getMessage());
    }
}
