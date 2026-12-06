package hai913i.tp3.spoon;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.Collectors;

import spoon.reflect.CtModel;
import spoon.reflect.code.CtConstructorCall;
import spoon.reflect.code.CtExecutableReferenceExpression;
import spoon.reflect.code.CtInvocation;
import spoon.reflect.code.CtTypeAccess;
import spoon.reflect.code.CtVariableRead;
import spoon.reflect.declaration.CtAnnotation;
import spoon.reflect.declaration.CtElement;
import spoon.reflect.declaration.CtExecutable;
import spoon.reflect.declaration.CtMethod;
import spoon.reflect.declaration.CtPackage;
import spoon.reflect.declaration.CtParameter;
import spoon.reflect.declaration.CtType;
import spoon.reflect.declaration.ModifierKind;
import spoon.reflect.reference.CtExecutableReference;
import spoon.reflect.reference.CtParameterReference;
import spoon.reflect.reference.CtTypeReference;
import spoon.reflect.visitor.filter.TypeFilter;

/**
 * La règle d'instrumentation R-D1, appliquée au modèle Spoon d'un service.
 *
 * <p>Elle ne modifie rien : elle rend une {@link Decision} par méthode écrite d'une
 * classe d'un paquet {@code ...service}. C'est {@link ProcesseurWithSpan} qui pose
 * l'annotation sur les méthodes retenues. Tout ce qu'on lit vient du modèle (modificateurs,
 * annotations, appels, constructions d'objets, lectures de variables), jamais du texte
 * du fichier.</p>
 *
 * <p>Deux motifs sont transitifs, à l'intérieur d'une même classe : on les calcule par
 * point fixe, en ajoutant à chaque tour les méthodes qui appellent une méthode déjà
 * marquée, jusqu'à ce que plus rien ne change.</p>
 */
public final class RegleInstrumentation {

    /** Le préfixe de domaine de chaque classe instrumentée : le premier mot de nos noms de span. */
    public static final Map<String, String> PREFIXES = Map.of(
            "ServiceLocations", "location",
            "Abonnes", "abonne",
            "ServiceParc", "parc");

    /** L'énoncé de la règle, recopié en tête du rapport. */
    public static final String TEXTE = String.join("\n",
            "R-D1 : toute méthode publique, d'instance, non abstraite, écrite dans le source,",
            "d'une classe annotée @Service ou @Component d'un paquet dont le nom finit par .service,",
            "reçoit @WithSpan(\"<préfixe>.<nom_de_la_méthode_en_snake_case>\"), sans aucun @SpanAttribute.",
            "Préfixes : ServiceLocations -> location, Abonnes -> abonne, ServiceParc -> parc ;",
            "une autre classe candidate arrête l'outil.",
            "Sont écartées, avec leur code : une méthode déjà annotée @WithSpan (DEJA_WITHSPAN),",
            "une méthode qui ouvre un span explicite (SPAN_EXPLICITE), une méthode qui lit Span.current(),",
            "directement ou par une méthode de sa classe (SPAN_COURANT), et une méthode qui construit",
            "une exception dont un argument lit un de ses paramètres, y compris dans un lambda, ou qui",
            "passe un de ses paramètres à une méthode de sa classe écartée pour ce motif",
            "(FAUTE_RECOPIE_PARAMETRE).");

    static final String WITH_SPAN = "io.opentelemetry.instrumentation.annotations.WithSpan";
    static final Set<String> COMPOSANTS = Set.of(
            "org.springframework.stereotype.Service",
            "org.springframework.stereotype.Component");
    private static final String SPAN = "io.opentelemetry.api.trace.Span";

    private final Map<String, String> prefixes;
    private final boolean gardes;

    /** La règle complète, avec la table de préfixes du projet. */
    public RegleInstrumentation() {
        this(PREFIXES, true);
    }

    /**
     * @param prefixes la table des préfixes, par nom simple de classe
     * @param gardes   faux pour la règle naïve : sans SPAN_COURANT ni FAUTE_RECOPIE_PARAMETRE
     */
    public RegleInstrumentation(Map<String, String> prefixes, boolean gardes) {
        this.prefixes = Map.copyOf(prefixes);
        this.gardes = gardes;
    }

    public boolean gardes() {
        return gardes;
    }

    /** Les classes examinées : celles d'un paquet dont le nom finit par {@code service}, imbriquées comprises. */
    public static List<CtType<?>> classesExaminees(CtModel modele) {
        List<CtType<?>> classes = new ArrayList<>();
        for (CtType<?> t : modele.getElements(new TypeFilter<CtType<?>>(CtType.class))) {
            CtPackage paquet = t.getPackage();
            if (paquet == null && t.getTopLevelType() != null) {
                paquet = t.getTopLevelType().getPackage();
            }
            String nom = paquet == null ? "" : paquet.getQualifiedName();
            if (nom.equals("service") || nom.endsWith(".service")) {
                classes.add(t);
            }
        }
        classes.sort(Comparator.comparing(CtType::getQualifiedName));
        return classes;
    }

    /**
     * Une décision par méthode écrite de chaque classe examinée, triée par classe puis
     * par signature. Les méthodes implicites (accesseurs d'un record, values() d'une
     * énumération) ne sont pas dans le source : elles ne sont pas listées.
     *
     * @return les décisions, et pour chaque méthode annotée, l'élément du modèle
     * @throws IllegalStateException si une classe candidate n'a pas de préfixe
     */
    public Resultat decider(CtModel modele) {
        List<Decision> decisions = new ArrayList<>();
        Map<CtMethod<?>, Decision> aAnnoter = new IdentityHashMap<>();
        for (CtType<?> t : classesExaminees(modele)) {
            boolean composant = estComposant(t);
            List<CtMethod<?>> methodes = t.getMethods().stream()
                    .filter(m -> !m.isImplicit())
                    .sorted(Comparator.comparing(RegleInstrumentation::signature))
                    .collect(Collectors.toList());
            if (methodes.isEmpty()) {
                continue;
            }
            String prefixe = null;
            if (composant) {
                prefixe = prefixes.get(t.getSimpleName());
                if (prefixe == null) {
                    throw new IllegalStateException("classe candidate sans préfixe dans la table : "
                            + t.getQualifiedName() + " (table : " + prefixes.keySet().stream().sorted()
                            .collect(Collectors.joining(", ")) + ")");
                }
            }
            Map<CtMethod<?>, String> courant = gardes ? touchantSpanCourant(t) : Map.of();
            Map<CtMethod<?>, String> recopie = gardes ? recopiantUnParametre(t) : Map.of();
            String classe = nomDeClasse(t);
            for (CtMethod<?> m : methodes) {
                Decision d = decider(m, classe, composant, prefixe, courant, recopie);
                decisions.add(d);
                if (d.estAnnotee()) {
                    aAnnoter.put(m, d);
                }
            }
        }
        decisions.sort(Comparator.comparing(Decision::cleDeTri));
        return new Resultat(decisions, aAnnoter);
    }

    /** Les décisions, et les méthodes du modèle à annoter avec la leur. */
    public record Resultat(List<Decision> decisions, Map<CtMethod<?>, Decision> aAnnoter) {
    }

    private Decision decider(CtMethod<?> m, String classe, boolean composant, String prefixe,
                             Map<CtMethod<?>, String> courant, Map<CtMethod<?>, String> recopie) {
        String sig = signature(m);
        if (!composant) {
            return Decision.ecartee(classe, sig, Raison.HORS_COMPOSANT, "");
        }
        if (!m.hasModifier(ModifierKind.PUBLIC)) {
            return Decision.ecartee(classe, sig, Raison.NON_PUBLIQUE, "");
        }
        if (m.hasModifier(ModifierKind.STATIC)) {
            return Decision.ecartee(classe, sig, Raison.STATIQUE, "");
        }
        if (m.isAbstract() || m.getBody() == null) {
            return Decision.ecartee(classe, sig, Raison.ABSTRAITE, "");
        }
        if (porte(m, WITH_SPAN)) {
            return Decision.ecartee(classe, sig, Raison.DEJA_WITHSPAN, "");
        }
        if (ouvreUnSpan(m)) {
            return Decision.ecartee(classe, sig, Raison.SPAN_EXPLICITE, "");
        }
        if (courant.containsKey(m)) {
            return Decision.ecartee(classe, sig, Raison.SPAN_COURANT, courant.get(m));
        }
        if (recopie.containsKey(m)) {
            return Decision.ecartee(classe, sig, Raison.FAUTE_RECOPIE_PARAMETRE, recopie.get(m));
        }
        return Decision.annotee(classe, sig, NomOperation.de(prefixe, m.getSimpleName()));
    }

    /**
     * Les méthodes de la classe qui lisent {@code Span.current()}, directement, ou en
     * appelant (ou en référençant) une méthode de la même classe qui le lit, par point fixe.
     *
     * @return pour chacune, le détail : « direct » ou « via &lt;signature&gt; »
     */
    public static Map<CtMethod<?>, String> touchantSpanCourant(CtType<?> t) {
        Map<CtMethod<?>, String> marquees = new IdentityHashMap<>();
        for (CtMethod<?> m : t.getMethods()) {
            if (m.getBody() != null && !m.getBody().getElements(RegleInstrumentation::litSpanCourant).isEmpty()) {
                marquees.put(m, "appelle Span.current()");
            }
        }
        boolean change = true;
        while (change) {
            change = false;
            for (CtMethod<?> m : trier(t.getMethods())) {
                if (marquees.containsKey(m) || m.getBody() == null) {
                    continue;
                }
                for (CtExecutableReference<?> appel : appelsInternes(m)) {
                    CtMethod<?> cible = methodeDeLaClasse(appel, t);
                    if (cible != null && cible != m && marquees.containsKey(cible)) {
                        marquees.put(m, "via " + signature(cible));
                        change = true;
                        break;
                    }
                }
            }
        }
        return marquees;
    }

    /**
     * Les méthodes de la classe qui construisent une exception dont un argument lit un
     * de leurs paramètres (le corps entier est parcouru, lambdas compris), puis, par
     * point fixe, celles qui passent un de leurs paramètres à une méthode déjà marquée.
     *
     * @return pour chacune, le détail : le type de l'exception construite, ou « via &lt;signature&gt; »
     */
    public static Map<CtMethod<?>, String> recopiantUnParametre(CtType<?> t) {
        Map<CtMethod<?>, String> marquees = new IdentityHashMap<>();
        CtTypeReference<Throwable> jetable = t.getFactory().Type().createReference(Throwable.class);
        for (CtMethod<?> m : t.getMethods()) {
            if (m.getBody() == null) {
                continue;
            }
            for (CtConstructorCall<?> construction : m.getBody().getElements(
                    new TypeFilter<CtConstructorCall<?>>(CtConstructorCall.class))) {
                CtTypeReference<?> type = construction.getType();
                boolean exception = type != null && type.isSubtypeOf(jetable);
                if (exception && construction.getArguments().stream().anyMatch(a -> litUnParametre(a, m))) {
                    marquees.put(m, "construit " + type.getSimpleName() + " avec un paramètre");
                    break;
                }
            }
        }
        boolean change = true;
        while (change) {
            change = false;
            for (CtMethod<?> m : trier(t.getMethods())) {
                if (marquees.containsKey(m) || m.getBody() == null) {
                    continue;
                }
                for (CtInvocation<?> appel : m.getBody().getElements(
                        new TypeFilter<CtInvocation<?>>(CtInvocation.class))) {
                    CtMethod<?> cible = methodeDeLaClasse(appel.getExecutable(), t);
                    if (cible != null && cible != m && marquees.containsKey(cible)
                            && appel.getArguments().stream().anyMatch(a -> litUnParametre(a, m))) {
                        marquees.put(m, "via " + signature(cible));
                        change = true;
                        break;
                    }
                }
            }
        }
        return marquees;
    }

    /** Vrai si l'expression, ou l'une de ses parties, lit un paramètre de cette méthode (pas d'un lambda). */
    static boolean litUnParametre(CtElement expression, CtMethod<?> m) {
        Predicate<CtVariableRead<?>> duParametre = lecture -> {
            if (!(lecture.getVariable() instanceof CtParameterReference<?> ref)) {
                return false;
            }
            CtParameter<?> p = ref.getDeclaration();
            return p != null && p.getParent() == m;
        };
        List<CtVariableRead<?>> lectures = new ArrayList<>(
                expression.getElements(new TypeFilter<CtVariableRead<?>>(CtVariableRead.class)));
        if (expression instanceof CtVariableRead<?> seule) {
            lectures.add(seule);
        }
        return lectures.stream().anyMatch(duParametre);
    }

    private static boolean litSpanCourant(CtInvocation<?> appel) {
        CtExecutableReference<?> ex = appel.getExecutable();
        if (!"current".equals(ex.getSimpleName()) || !appel.getArguments().isEmpty()) {
            return false;
        }
        if (ex.getDeclaringType() != null && SPAN.equals(ex.getDeclaringType().getQualifiedName())) {
            return true;
        }
        return appel.getTarget() instanceof CtTypeAccess<?> acces
                && acces.getAccessedType() != null
                && SPAN.equals(acces.getAccessedType().getQualifiedName());
    }

    private static boolean ouvreUnSpan(CtMethod<?> m) {
        return !m.getBody().getElements(
                (CtInvocation<?> appel) -> "spanBuilder".equals(appel.getExecutable().getSimpleName())).isEmpty();
    }

    /** Les appels d'une méthode et ses références de méthode ({@code this::aide}). */
    private static List<CtExecutableReference<?>> appelsInternes(CtMethod<?> m) {
        List<CtExecutableReference<?>> refs = new ArrayList<>();
        for (CtInvocation<?> i : m.getBody().getElements(new TypeFilter<CtInvocation<?>>(CtInvocation.class))) {
            refs.add(i.getExecutable());
        }
        for (CtExecutableReferenceExpression<?, ?> r : m.getBody().getElements(
                new TypeFilter<CtExecutableReferenceExpression<?, ?>>(CtExecutableReferenceExpression.class))) {
            refs.add(r.getExecutable());
        }
        return refs;
    }

    /** La méthode de la classe {@code t} que désigne la référence, ou {@code null}. */
    private static CtMethod<?> methodeDeLaClasse(CtExecutableReference<?> ref, CtType<?> t) {
        CtExecutable<?> declaration = ref.getExecutableDeclaration();
        if (declaration instanceof CtMethod<?> methode && methode.getDeclaringType() == t) {
            return methode;
        }
        return null;
    }

    private static List<CtMethod<?>> trier(Set<CtMethod<?>> methodes) {
        return methodes.stream().sorted(Comparator.comparing(RegleInstrumentation::signature)).toList();
    }

    static boolean estComposant(CtType<?> t) {
        return t.getAnnotations().stream().anyMatch(a -> COMPOSANTS.contains(nomAnnotation(a)));
    }

    static boolean porte(CtMethod<?> m, String annotation) {
        return m.getAnnotations().stream().anyMatch(a -> annotation.equals(nomAnnotation(a)));
    }

    private static String nomAnnotation(CtAnnotation<?> a) {
        return a.getAnnotationType() == null ? "" : a.getAnnotationType().getQualifiedName();
    }

    /** Le nom de la méthode et les types simples de ses paramètres, jamais leurs noms. */
    public static String signature(CtMethod<?> m) {
        return m.getSimpleName() + "(" + m.getParameters().stream()
                .map(p -> p.getType() == null ? "?" : p.getType().getSimpleName())
                .collect(Collectors.joining(", ")) + ")";
    }

    /** Le nom simple d'une classe, préfixé de ses classes englobantes : {@code ServiceLocations.Motif}. */
    static String nomDeClasse(CtType<?> t) {
        List<String> noms = new ArrayList<>();
        for (CtType<?> c = t; c != null; c = c.getDeclaringType()) {
            noms.add(0, c.getSimpleName());
        }
        return String.join(".", noms);
    }

    /** Le nombre de décisions par raison, dans l'ordre de l'énumération. */
    public static Map<Raison, Integer> compter(List<Decision> decisions) {
        Map<Raison, Integer> parRaison = new HashMap<>();
        for (Decision d : decisions) {
            if (!d.estAnnotee()) {
                parRaison.merge(d.raison(), 1, Integer::sum);
            }
        }
        return parRaison;
    }
}
