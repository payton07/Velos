package essai.service;

import java.util.List;
import java.util.Optional;

import org.springframework.stereotype.Service;

import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.instrumentation.annotations.WithSpan;

/**
 * Le service d'essai : une méthode par cas de la règle R-D1.
 *
 * <p>Ce commentaire, comme ceux des méthodes, doit sortir intact.</p>
 */
@Service
public class ServiceEssai {

    private final Tracer tracer;

    ServiceEssai(Tracer tracer) {
        this.tracer = tracer;
    }

    /** Annotée : essai.lister. */
    public List<String> lister() {
        return List.of("a", "b");
    }

    // Annotée : essai.compter_elements (un commentaire de ligne, gardé).
    public int compterElements(String code) {
        return code.length();
    }

    String interne() {
        return "non publique";
    }

    public static String utilitaire(String x) {
        return x.trim();
    }

    @WithSpan("essai.deja")
    public void deja() {
    }

    public void explicite() {
        tracer.spanBuilder("essai.explicite").startSpan().end();
    }

    public void evenement() {
        Span.current().addEvent("essai.evenement");
    }

    public void viaAide() {
        aide();
    }

    private static void aide() {
        Span.current().addEvent("essai.aide");
    }

    // Deux niveaux : chaineCourant passe par relaisCourant, qui passe par aide.
    public void chaineCourant() {
        relaisCourant();
    }

    private void relaisCourant() {
        aide();
    }

    public String chaineFaute(String code) {
        return relaisFaute(code);
    }

    private String relaisFaute(String code) {
        return lire(code);
    }

    public void viaReference(List<String> l) {
        l.forEach(ServiceEssai::trace);
    }

    private static void trace(String s) {
        Span.current().addEvent(s);
    }

    public String lire(String code) {
        return chercher(code).orElseThrow(() -> new IllegalArgumentException("introuvable : " + code));
    }

    public void direct(String code) {
        if (code.isEmpty()) {
            throw new FauteEssai(code);
        }
    }

    public String rapport(String code) {
        return lire(code).trim();
    }

    public String lireFixe() {
        return lire("ST-FIXE");
    }

    public String messageFixe(String code) {
        if (code == null) {
            throw new IllegalStateException("message fixe");
        }
        return code;
    }

    public List<String> parametreDeLambda(List<String> l) {
        return l.stream().map(x -> new RuntimeException(x).getMessage()).toList();
    }

    private Optional<String> chercher(String code) {
        return Optional.ofNullable(code.isEmpty() ? null : code);
    }
}
