package hai913i.tp3.spoon;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;

import io.opentelemetry.instrumentation.annotations.WithSpan;
import spoon.processing.AbstractProcessor;
import spoon.reflect.declaration.CtAnnotation;
import spoon.reflect.declaration.CtCompilationUnit;
import spoon.reflect.declaration.CtImport;
import spoon.reflect.declaration.CtMethod;
import spoon.reflect.reference.CtTypeReference;

/**
 * Pose {@code @WithSpan("<nom>")} sur les méthodes que la règle a retenues.
 *
 * <p>Tout passe par le modèle : l'annotation est un élément {@code CtAnnotation} créé
 * par la fabrique de Spoon à partir de {@code WithSpan.class}, avec une seule valeur,
 * le nom du span. Aucun {@code @SpanAttribute} n'est posé, sur aucun paramètre.
 * L'import est un élément {@code CtImport} ajouté à l'unité de compilation, une seule
 * fois, et seulement s'il n'y est pas déjà. Aucun morceau de code n'est écrit sous
 * forme de texte. Chaque unité modifiée est ensuite imprimée en entier depuis le modèle.</p>
 */
public class ProcesseurWithSpan extends AbstractProcessor<CtMethod<?>> {

    private final Map<CtMethod<?>, Decision> aAnnoter;
    private final Map<CtCompilationUnit, List<CtAnnotation<?>>> annotations = new IdentityHashMap<>();
    private final Map<CtCompilationUnit, List<CtImport>> imports = new IdentityHashMap<>();

    public ProcesseurWithSpan(Map<CtMethod<?>, Decision> aAnnoter) {
        this.aAnnoter = aAnnoter;
    }

    @Override
    public boolean isToBeProcessed(CtMethod<?> methode) {
        return aAnnoter.containsKey(methode);
    }

    @Override
    public void process(CtMethod<?> methode) {
        Decision decision = aAnnoter.get(methode);
        CtAnnotation<WithSpan> annotation = getFactory().Annotation()
                .annotate(methode, WithSpan.class, "value", decision.nomSpan());
        //  Le nom court à l'impression : c'est l'import ajouté ci-dessous qui le rend valide.
        annotation.getAnnotationType().setSimplyQualified(true);
        CtCompilationUnit unite = methode.getPosition().getCompilationUnit();
        if (unite == null) {
            throw new IllegalStateException("méthode sans fichier source : " + decision.cleDeTri());
        }
        importerUneFois(unite);
        annotations.computeIfAbsent(unite, u -> new ArrayList<>()).add(annotation);
    }

    private void importerUneFois(CtCompilationUnit unite) {
        CtTypeReference<WithSpan> type = getFactory().Type().createReference(WithSpan.class);
        boolean present = unite.getImports().stream()
                .map(CtImport::getReference)
                .anyMatch(r -> r instanceof CtTypeReference<?> t
                        && RegleInstrumentation.WITH_SPAN.equals(t.getQualifiedName()));
        if (!present) {
            CtImport imp = getFactory().createImport(type);
            unite.getImports().add(imp);
            imports.computeIfAbsent(unite, u -> new ArrayList<>()).add(imp);
        }
    }

    /** Les unités de compilation modifiées, triées par chemin. */
    public List<CtCompilationUnit> unitesModifiees() {
        return annotations.keySet().stream()
                .sorted(Comparator.comparing(u -> u.getFile().getPath()))
                .toList();
    }

    /** Les annotations ajoutées à une unité, dans l'ordre où on les a posées. */
    public List<CtAnnotation<?>> annotationsAjoutees(CtCompilationUnit unite) {
        return annotations.getOrDefault(unite, List.of());
    }

    /** Les imports ajoutés à une unité (au plus un). */
    public List<CtImport> importsAjoutes(CtCompilationUnit unite) {
        return imports.getOrDefault(unite, List.of());
    }
}
