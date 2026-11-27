package hai913i.tp3.locations.service;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.spi.LoggingEventBuilder;
import org.springframework.stereotype.Service;

import hai913i.tp3.locations.depot.LocationDepot;
import hai913i.tp3.locations.domaine.Location;
import hai913i.tp3.locations.domaine.Tarif;
import hai913i.tp3.locations.parc.MouvementDistant;
import hai913i.tp3.locations.parc.MouvementRefuse;
import hai913i.tp3.locations.parc.ParcDistant;
import hai913i.tp3.locations.parc.ParcIndisponible;
import hai913i.tp3.locations.parc.ParcInjoignable;
import hai913i.tp3.locations.parc.ParcReponseAnormale;
import hai913i.tp3.locations.parc.StationDistante;
import hai913i.tp3.locations.parc.StationInconnue;
import io.opentelemetry.api.trace.Span;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.api.trace.Tracer;
import io.opentelemetry.context.Scope;

/**
 * Les règles de la location.
 *
 * <p>C'est la couche qui porte les décisions du métier :
 * qui a le droit de louer, quel vélo sort, combien coûte un trajet.
 * Elle s'appuie sur trois collaborateurs :
 * le registre des locations,
 * le parc (derrière un port, {@link ParcDistant})
 * et une horloge.</p>
 *
 * <p>Elle ignore qu'il existe un protocole HTTP.
 * Elle rend des objets du métier ou lève une faute du métier.</p>
 *
 * <p>Journalisation (grille A1, lignes 4, 6 et 7) : c'est la seule couche
 * qui sache à quelle étape d'une opération on se trouve. On y écrit donc les jalons
 * du métier ({@code location.ouverte}, {@code location.cloturee}, en INFO) et les
 * échecs ({@code location.echec}, en WARN pour un refus, en ERROR pour une panne).
 * On n'y écrit jamais l'adresse, le mot de passe, ni un objet entier.</p>
 *
 * <p>Traces (étape B2, grille lignes 4, 6 et 7) : deux spans explicites,
 * {@code location.ouverture} et {@code location.restitution}, qui portent les mêmes
 * champs que les jalons du journal. Ils englobent leurs étapes : la vérification de
 * l'abonné ({@code abonne.verification}), l'appel au parc et les écritures en base
 * deviennent leurs enfants. En échec, le span passe en ERROR avec le motif pour
 * description, refus compris (A1 §3). On n'y enregistre jamais l'exception : son
 * message peut contenir une saisie (un code de station, une référence).</p>
 */
@Service
public class ServiceLocations {

    private static final Logger JOURNAL = LoggerFactory.getLogger(ServiceLocations.class);

    /**
     * Ce qu'on sait d'une faute connue : son motif, le service qui en est la cause,
     * s'il s'agit d'une panne (ERROR) ou d'un refus normal (WARN), et ce que la faute
     * nous apprend de la station demandée.
     */
    private record Motif(String code, String serviceEnCause, boolean panne, Station station) {
    }

    /**
     * Ce qu'on sait de la station au moment de l'échec (étape A3).
     *
     * <p>Le code vient de l'utilisateur. On ne l'écrit que si le parc l'a reconnu :
     * {@code location.station} ne prend ainsi que les six codes du parc ou
     * « inconnue », et aucun texte saisi ne peut sortir par ce champ.</p>
     */
    private enum Station {
        /** Le parc a trouvé la station, puis a refusé le mouvement : on écrit le code. */
        RECONNUE,
        /** Le parc ne connaît pas ce code : on écrit « inconnue ». */
        INCONNUE,
        /** Personne n'a encore vérifié la station : on n'écrit pas le champ. */
        NON_VERIFIEE
    }

    private final LocationDepot depot;
    private final ParcDistant parc;
    private final Abonnes abonnes;
    private final Clock horloge;
    private final Tracer tracer;

    ServiceLocations(LocationDepot depot, ParcDistant parc, Abonnes abonnes, Clock horloge,
                     Tracer tracer) {
        this.depot = depot;
        this.parc = parc;
        this.abonnes = abonnes;
        this.horloge = horloge;
        this.tracer = tracer;
    }

    /** Les stations, telles que le parc les décrit. */
    public List<StationDistante> stations() {
        return parc.stations();
    }

    public List<Location> locations() {
        return depot.toutes();
    }

    public Location location(String reference) {
        return depot.parReference(reference)
                .orElseThrow(() -> new LocationIntrouvable(reference));
    }

    /**
     * Ouvre une location.
     * Vérifie l'abonné, fait retirer un vélo par le parc,
     * et enregistre le départ.
     *
     * <p>Le mot de passe sert à {@link Abonnes#verifier} et s'arrête là.
     * De l'adresse, seul le domaine est conservé.</p>
     *
     * <p>Span {@code location.ouverture} (Q2, Q3) : l'agent voit une requête
     * {@code POST /locations}, mais ni ses étapes, ni la station (elle est dans le
     * corps), ni la référence (elle naît dans le registre).</p>
     *
     * <p>Les {@code catch} sont à l'intérieur du bloc où le span est courant, et le
     * span se ferme dans le {@code finally} : l'événement {@code location.echec} écrit
     * dans un {@code catch} porte donc encore l'identifiant du span.</p>
     *
     * @throws AbonneRefuse l'abonné n'a pas été reconnu
     */
    public Location ouvrir(String codeStation, String courriel, String motDePasse) {
        Span span = tracer.spanBuilder("location.ouverture").startSpan();
        try (Scope portee = span.makeCurrent()) {
            //  Un try par étape : l'étape journalisée est celle où la faute est née.
            String domaine;
            try {
                domaine = abonnes.verifier(courriel, motDePasse);
            } catch (RuntimeException faute) {
                throw echec(span, "ouverture", "abonne", codeStation, faute);
            }
            MouvementDistant mouvement;
            try {
                mouvement = parc.retirer(codeStation);
            } catch (RuntimeException faute) {
                throw echec(span, "ouverture", "retrait_parc", codeStation, faute);
            }
            Location location;
            try {
                location = depot.ouvrir(mouvement.identifiantVelo(), codeStation,
                                        horloge.instant(), domaine);
            } catch (RuntimeException faute) {
                throw echec(span, "ouverture", "registre", codeStation, faute);
            }
            //  Après l'enregistrement : la référence n'existe qu'à partir d'ici.
            span.setAttribute("location.reference", location.reference());
            span.setAttribute("location.station_depart", location.codeDepart());
            JOURNAL.atInfo().setMessage("location.ouverte")
                    .addKeyValue("location.reference", location.reference())
                    .addKeyValue("location.station_depart", location.codeDepart())
                    .log();
            return location;
        } finally {
            span.end();
        }
    }

    /**
     * Clôture une location.
     * Fait déposer le vélo par le parc,
     * puis calcule la durée et le montant.
     *
     * <p>Span {@code location.restitution} (Q2, Q3) : la durée et le montant sont
     * calculés ici, dans {@link Tarif}, et ne passent par aucune bibliothèque que
     * l'agent instrumente. Même structure que {@link #ouvrir}.</p>
     *
     * @throws LocationIntrouvable    la référence est inconnue
     * @throws LocationDejaCloturee   le vélo a déjà été rendu
     */
    public Location restituer(String reference, String codeStation) {
        Span span = tracer.spanBuilder("location.restitution").startSpan();
        try (Scope portee = span.makeCurrent()) {
            Location location;
            try {
                location = location(reference);
                //  Dès que la location est trouvée : la référence est alors une valeur
                //  du registre, et non plus une saisie. Elle reste donc absente pour
                //  location_introuvable, et présente pour deja_cloturee.
                span.setAttribute("location.reference", location.reference());
                span.setAttribute("location.station_depart", location.codeDepart());
                if (!location.enCours()) {
                    throw new LocationDejaCloturee(reference);
                }
            } catch (RuntimeException faute) {
                throw echec(span, "restitution", "registre", codeStation, faute);
            }
            try {
                parc.deposer(codeStation, location.identifiantVelo());
            } catch (RuntimeException faute) {
                throw echec(span, "restitution", "depot_parc", codeStation, faute);
            }
            Instant fin = horloge.instant();
            int duree = Tarif.dureeMinutes(location.debut(), fin);
            BigDecimal montant = Tarif.montant(duree);
            Location cloturee;
            try {
                cloturee = depot.cloturer(reference, codeStation, fin, duree, montant);
            } catch (RuntimeException faute) {
                throw echec(span, "restitution", "registre", codeStation, faute);
            }
            span.setAttribute("location.station_arrivee", cloturee.codeArrivee());
            span.setAttribute("location.duree_minutes", cloturee.dureeMinutes());
            span.setAttribute("location.montant", cloturee.montant().doubleValue());
            JOURNAL.atInfo().setMessage("location.cloturee")
                    .addKeyValue("location.reference", cloturee.reference())
                    .addKeyValue("location.station_depart", cloturee.codeDepart())
                    .addKeyValue("location.station_arrivee", cloturee.codeArrivee())
                    .addKeyValue("location.duree_minutes", cloturee.dureeMinutes())
                    .addKeyValue("location.montant", cloturee.montant())
                    .log();
            return cloturee;
        } finally {
            span.end();
        }
    }

    /**
     * Établit le rapport d'exploitation d'une location.
     *
     * <p>Pour cela, il faut une donnée que seul le parc sait calculer,
     * mais la calculer prend du temps.
     * C'est l'opération dont l'exploitation se plaint.</p>
     *
     * @throws LocationIntrouvable la référence est inconnue
     */
    public Rapport rapport(String reference) {
        Location location = location(reference);
        int indice = parc.indiceRotation(location.codeDepart());
        int locationsDepuis = depot.comptePourDepart(location.codeDepart());
        return new Rapport(reference, location.codeDepart(), indice, locationsDepuis);
    }

    /**
     * Journalise l'échec d'une opération, le reporte sur son span, puis rend la faute
     * pour qu'on la relance telle quelle (le comportement HTTP ne change donc pas).
     *
     * <p>Seules les fautes connues sont journalisées. Une faute inattendue (une panne
     * de la base, par exemple) est relancée sans rien écrire : le serveur la journalise
     * déjà en ERROR, et la classer ici sous une étape serait faux. Son span passe
     * seulement en ERROR, avec la description « inattendu » et aucun autre attribut.</p>
     *
     * <p>Le span est reçu en paramètre plutôt que lu par {@code Span.current()} : la
     * dépendance se voit, et un test peut la vérifier. Sur le span, la description du
     * statut est le motif (huit valeurs), jamais le message de la faute.</p>
     */
    private static RuntimeException echec(Span span, String operation, String etape,
                                          String station, RuntimeException faute) {
        Motif motif = motifDe(faute);
        if (motif == null) {
            span.setStatus(StatusCode.ERROR, "inattendu");
            return faute;
        }
        span.setAttribute("location.etape", etape);
        span.setAttribute("location.motif", motif.code());
        span.setAttribute("location.service_en_cause", motif.serviceEnCause());
        if (motif.station() == Station.RECONNUE) {
            span.setAttribute("location.station", station);
        } else if (motif.station() == Station.INCONNUE) {
            span.setAttribute("location.station", "inconnue");
        }
        span.setStatus(StatusCode.ERROR, motif.code());
        LoggingEventBuilder evenement = motif.panne() ? JOURNAL.atError() : JOURNAL.atWarn();
        evenement = evenement.setMessage("location.echec")
                .addKeyValue("location.operation", operation)
                .addKeyValue("location.etape", etape)
                .addKeyValue("location.motif", motif.code())
                .addKeyValue("location.service_en_cause", motif.serviceEnCause());
        if (motif.station() == Station.RECONNUE) {
            evenement = evenement.addKeyValue("location.station", station);
        } else if (motif.station() == Station.INCONNUE) {
            evenement = evenement.addKeyValue("location.station", "inconnue");
        }
        //  Pour une panne, l'exception est passée en dernier (setCause) : la pile est
        //  imprimée. Pour un refus, elle n'apprendrait rien.
        if (motif.panne()) {
            evenement = evenement.setCause(faute);
        }
        evenement.log();
        return faute;
    }

    /**
     * La correspondance entre une faute et son motif, à un seul endroit.
     * Les sous-classes de {@link ParcIndisponible} sont testées avant elle.
     */
    private static Motif motifDe(RuntimeException faute) {
        if (faute instanceof AbonneRefuse) {
            return new Motif("abonne_refuse", "locations", false, Station.NON_VERIFIEE);
        }
        if (faute instanceof LocationIntrouvable) {
            return new Motif("location_introuvable", "locations", false, Station.NON_VERIFIEE);
        }
        if (faute instanceof LocationDejaCloturee) {
            return new Motif("deja_cloturee", "locations", false, Station.NON_VERIFIEE);
        }
        if (faute instanceof StationInconnue) {
            return new Motif("station_inconnue", "parc", false, Station.INCONNUE);
        }
        if (faute instanceof MouvementRefuse) {
            return new Motif("mouvement_refuse", "parc", false, Station.RECONNUE);
        }
        if (faute instanceof ParcInjoignable) {
            return new Motif("parc_injoignable", "parc", true, Station.NON_VERIFIEE);
        }
        if (faute instanceof ParcReponseAnormale) {
            return new Motif("parc_reponse_anormale", "parc", true, Station.NON_VERIFIEE);
        }
        if (faute instanceof ParcIndisponible) {
            //  503 du parc : la station existe, mais elle est hors service.
            return new Motif("parc_indisponible", "parc", false, Station.RECONNUE);
        }
        return null;
    }
}
