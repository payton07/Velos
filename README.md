# Vélos en libre-service — projet de démarrage du TP 3
Une application **qui fonctionne** et que **vous n'avez pas écrite**.
Votre travail est de la rendre **observable**, afin de répondre à des questions d'exploitation précises.

---

## 0. Installer : les trois archives ne font qu'un seul projet

Moodle distribue **trois** archives, et elles portent **la même racine**.
Extrayez-les l'une après l'autre **dans le même dossier parent** :

```
starter.zip      ->  velos-tp3/
resources.zip    ->  velos-tp3/resources/
examples.zip     ->  velos-tp3/examples/
```

Vous obtenez **une seule arborescence** :

```
velos-tp3/
|-- parc/            locations/      frontend/     (starter.zip)
|-- scripts/         package.json    README.md     (starter.zip)
|-- resources/       scénarios, contrôles, sentinelle, agent   (resources.zip)
`-- examples/        micro-exemple Java et les deux lecteurs   (examples.zip)
```

Rien n'est à déplacer ni à renommer ensuite.

### Partir du dépôt Git

Le code de ce rendu est dans un dépôt Git, qui tient le rôle de `starter.zip`.
`resources.zip` et `examples.zip` restent à télécharger sur Moodle : ce sont les ressources de l'enseignant, et le dépôt ne les contient pas.

```
git clone https://github.com/payton07/Velos.git velos-tp3
# les deux archives de Moodle se placent à côté de velos-tp3/, puis on les extrait ici
unzip resources.zip
unzip examples.zip
cd velos-tp3
```

Comme elles portent la racine `velos-tp3/`, on les extrait dans le dossier qui **contient** `velos-tp3/`, et non dedans : on obtient `velos-tp3/resources/` et `velos-tp3/examples/`.
Sans `unzip`, l'extracteur du système fait la même chose, à condition de choisir ce même dossier.

Dans les blocs de commandes de ce README, une ligne qui commence par `#` est une indication : elle ne se tape pas, et un shell l'ignore de toute façon.
Chaque autre ligne se copie telle quelle dans `sh` ou `zsh` ; ce qui est entre `<` et `>` est à remplacer par la valeur indiquée.

**Toutes** les commandes de ce README, du sujet et des deux autres README se lancent depuis la racine `velos-tp3/`, sauf lorsqu'elles disent explicitement de changer de répertoire (`cd frontend`).
Sous Windows, extrayez dans un dossier court comme `C:\tp3` (voir §10).

---

## 1. Ce que l'application fait

Un parc de vélos en libre-service.
On consulte les stations, on retire un vélo, on le rend ailleurs, et on consulte un rapport d'exploitation.

Trois processus coopèrent :

| Processus   | Port | Rôle                                                                                            |
| ----------- | ---- | ----------------------------------------------------------------------------------------------- |
| `frontend`  | 4200 | l'interface web (Angular) ; elle ne parle qu'au service des locations                           |
| `locations` | 8080 | le registre des locations, l'abonnement, la facturation ; **seul point d'entrée** du navigateur |
| `parc`      | 8081 | les stations et les vélos ; appelé **uniquement** par `locations`                               |

```
navigateur  ──►  locations  ──►  parc  ──►  H2
  (4200)          (8080)        (8081)
```

Chaque service a sa propre base H2 **en mémoire**, recréée à chaque démarrage.

---

## 2. Architecture

Les deux services sont organisés de la même façon, et le sens des dépendances ne s'inverse jamais.

```
api/          le bord HTTP qui convertit une requête en appel de service.
              Ne calcule rien, ne décide rien, ne traduit aucune erreur.
api/vue/      ce qui entre et ce qui sort, en types dédiés.
service/      les règles du métier qui rend un objet du métier,
              ou lève une faute du métier.
              Ignore qu'il existe un protocole HTTP.
domaine/      ce que le métier manipule. Aucune annotation technique.
depot/        ce que le métier attend du stockage (une interface).
depot/jpa/    la seule implémentation qui connaisse une base de données.
configuration/ le câblage : horloge, client HTTP, CORS, données de départ.
```

Le service des locations a une couche `parc/` de plus définissant le **port** vers l'autre service.
`ParcDistant` est une interface ; `ClientParcHttp` en est la seule implémentation.
C'est pour cette raison que `ServiceLocationsTest` s'exécute sans Spring, sans base et sans réseau.

Le frontal suit la même discipline :

```
core/configuration.ts   l'unique endroit qui connaisse une URL
parc/parc-models.ts     des types, sans comportement
parc/parc-api.ts        les routes et les charges utiles
parc/parc-errors.ts     la traduction des échecs en trois catégories
parc/parc-store.ts      l'état et les quatre gestes de l'utilisateur
parc/*-list, parc-page  l'affichage ; aucun composant n'appelle l'API
```

---

## 3. Ce qu'on a ajouté

Le projet de démarrage n'émettait aucune télémétrie : aucune ligne de journal, aucun span, aucune dépendance OpenTelemetry, aucun Collector.
Voici ce qu'on y a ajouté.

- **Des journaux JSON** : les événements du métier (`location.ouverte`, `location.cloturee`, `location.echec`, `parc.mouvement_refuse`) sont écrits par `ServiceLocations` et `ServiceParc`, en JSON dans `journaux/<service>.log` et lisibles dans la console ; le navigateur écrit `geste.termine` et `geste.echec` dans la sienne.
- **Des spans manuels** là où l'agent ne voit rien : `location.ouverture`, `location.restitution` et `parc.consolidation_indice` (spans explicites), `abonne.verification` (annotation `@WithSpan`) et un span par geste dans le navigateur ; le reste (HTTP, client HTTP, dépôts, ORM, SQL) vient de l'agent Java OpenTelemetry.
- **Une chaîne Collector et Jaeger** dans `observabilite/` : les deux JVM exportent en OTLP/gRPC (4317), le navigateur en OTLP/HTTP (4318), et le Collector (distribution contrib 0.162.0) est le seul à parler à Jaeger (16686) ; il masque au passage ce qu'aucun service ne doit publier (voir le tableau plus bas).
- **La propagation et la corrélation** : un geste du navigateur et toutes les requêtes qu'il entraîne forment une seule trace (`traceparent`, autorisé par le CORS des locations), et chaque ligne de journal porte le `trace_id` et le `span_id` de son span.
- **Des contrôles et des diagnostics rejouables** dans `scripts/` : un contrôle par point de contrôle, trois scénarios ajoutés (8 à 10), et `diagnostiquer.mjs`, qui répond à Q1 et Q2 avec des nombres tirés des traces (§7).
- **Une comparaison avant / après du Collector** (bonus D2, §12) : un mode de comparaison, qui ne change pas la configuration de base, et `comparer-collector.mjs`, qui montre sur la même trace ce que le masquage retire ou remplace.
- **Une métrique** (bonus D3, §13) : la jauge `parc.velos.disponibles`, le nombre de vélos retirables par station, exportée par le parc toutes les 5 s, et `observer-disponibilites.mjs`, qui la lit à la sortie du Collector et la compare à l'API.
- **Un second backend, Prometheus** (bonus D4, §14) : le Collector expose la jauge au format de Prometheus sur un port interne (8889), un conteneur `velos-prometheus` la lit toutes les 5 s et la garde en séries temporelles, lisibles sur **http://127.0.0.1:9095** ; `interroger-prometheus.mjs` interroge son API, compare la série à l'API du parc et contrôle ses étiquettes.
- **Une instrumentation par transformation de source** (bonus D1, §15) : un outil à part, `outils/instrumenteur-spoon/`, lit chaque service avec Spoon et pose `@WithSpan` sur les méthodes que désigne une règle écrite (R-D1), dans une copie du module (`target/spoon/<service>/`) ; `instrumenter-spoon.mjs` construit et teste ces copies, et `comparer-spoon.mjs` rejoue les mêmes requêtes sur les services d'origine puis sur les copies. Les sources de `parc/` et `locations/` ne changent pas.

Un changement de comportement est assumé.
Un code de station **mal formé** (qui ne suit pas `ST-` puis 2 à 20 majuscules) est refusé en **400** par le service des locations, avant d'atteindre le métier, au lieu du 404 que renvoyait le parc : un texte quelconque tapé à cet endroit (un mot de passe, une adresse) ne part ainsi jamais au parc et ne peut finir dans aucun journal.
Un code bien formé mais inconnu (`ST-AILLEURS`) donne toujours 404, et les 21 contrôles de `verifier-fonctionnel.mjs` passent.

Une limite est observée sans être corrigée : une ouverture **valide** envoyée avec un en-tête `Accept` que le service ne sait pas produire (`text/plain`) crée la location, **puis** reçoit un 406.
Spring choisit le format de la réponse après l'exécution du contrôleur ; on l'a constaté en rejouant la requête (406, et la location suivante apparaît dans `GET /locations`).
C'est pour cela que `requetes-hostiles.mjs` envoie son `Accept` piégé sur une lecture.

### Ce qu'on a choisi de ne pas collecter, et pourquoi

| Donnée | Ce qu'on fait | Pourquoi | Ce qui le vérifie |
| ------ | ------------- | -------- | ----------------- |
| mot de passe et adresse complète | `Abonnes.verifier` est le seul à les lire ; son span `abonne.verification` n'a aucun `@SpanAttribute`, `DemandeLocation.toString()` ne montre aucune valeur, et ni le journal ni nos spans ne les reçoivent | c'est exactement ce qu'un incident de confidentialité ferait sortir, et aucune question ne les demande | `verifier-confidentialite.mjs` (secret, fragment, nom de champ, adresse), `requetes-hostiles.mjs` |
| domaine de l'adresse | on le garde dans le registre des locations, sans l'écrire ni dans un journal ni sur un span | la sentinelle l'autorise, mais aucune de nos questions n'en a besoin | la sentinelle compte `domaine_seul` : 0 sur les journaux et les preuves |
| identifiant du vélo | il part au parc dans le corps du dépôt, jamais dans le chemin ; le parc n'écrit que des codes dans `parc.mouvement_refuse`, et pas le message de la faute, qui le contient | aucune question ne porte sur un vélo précis | aucune occurrence de `V-0` dans les journaux ni dans Jaeger |
| corps des requêtes et des réponses | Spring Web reste en ERROR, les 400 répondent avec les seuls noms des champs, et l'agent ne lit pas les corps | un corps contient le mot de passe ; en DEBUG, Spring l'imprimerait | `requetes-hostiles.mjs` : aucune réponse ni ligne ne recopie la saisie |
| en-têtes HTTP | on ne configure aucune capture d'en-tête dans l'agent ; mais l'agent tire quand même trois en-têtes en attributs du span SERVER : `User-Agent` dans `user_agent.original`, `Host` dans `server.address`, `X-Forwarded-For` et `Forwarded` dans `client.address`. Le Collector retire `user_agent.original`, ne garde `server.address` que s'il vaut `localhost`, `127.0.0.1` ou `::1`, et ne garde `client.address` et `network.peer.address` que s'ils ont la forme d'une adresse IPv4 ou IPv6 ; sinon, il les remplace par `REDACTED` | `Authorization` ou un en-tête piégé recopierait un secret ; l'appelant écrit ces trois en-têtes comme il veut, et Tomcat refuse un `Host` mal formé (400) après l'ouverture du span | aucun attribut `http.request.header.*` ni `user_agent.original` dans Jaeger ; `requetes-hostiles.mjs` (en-têtes piégés) puis la sentinelle ; `observabilite.test.mjs` |
| message et pile d'exception sur nos spans explicites | le statut ERROR porte le motif (`station_inconnue`, `inattendu`…), jamais le message, et on n'appelle jamais `recordException` ; le navigateur fait de même | le message d'une faute recopie souvent une saisie (un code, une référence) | `controler-traces.mjs`, la sentinelle |
| exception sur `abonne.verification` | c'est l'agent qui l'enregistre, parce que le span vient de `@WithSpan` : il garde `AbonneRefuse` et son message, qui est fixe (« abonné ou mot de passe incorrect ») et ne contient ni l'adresse ni le mot de passe | c'est la seule exception que l'agent voit passer sur nos spans, et on a choisi un message qui ne dit rien de la saisie | dans Jaeger, les événements `exception` de ce span n'ont que ce message, et aucun autre span n'en porte |
| code de station non reconnu | on écrit « inconnue » à la place, dans le journal comme sur le span, des deux côtés | le code vient de l'utilisateur : on n'écrit que les six codes lus en base | `requetes-hostiles.mjs` : `parc.station=inconnue` |
| `motDePasse` ou `courriel` en paramètre d'URL | l'agent remplace leur valeur par `REDACTED` ; comme il en garde le nom, notre filtre `FiltreUrlTelemetrie` remplace en plus toute `url.query` présente par `REDACTED`, puisque aucune route n'a de paramètre | un client maladroit peut les mettre dans l'URL, et le nom `motDePasse` est lui-même compté par la sentinelle | dans Jaeger, `url.query` vaut `REDACTED` ; `FiltreUrlTelemetrieTest` dans chaque service |
| chemin non conforme (`url.path`) | deux défenses, avec les mêmes routes : `FiltreUrlTelemetrie`, dans chaque service, remplace `url.path` par `REDACTED` sur le span SERVER de l'agent quand le chemin n'a pas la forme d'une route du service (`/stations/ST-…` pour le parc, `/locations/L-nnnn…` pour les locations), sans changer ni la requête ni la réponse ; puis le processeur `transform/confidentialite` du Collector applique la même règle à tous les spans | l'agent recopie le chemin reçu tel quel, et `encodeURIComponent` ne code ni `!` ni `-` : un mot de passe mis dans le chemin ressortait en clair dans Jaeger. Tomcat rejette en 400 certaines URL (`%2F`, `%5C`, `%00`, `%` seul) avant tout filtre, alors que l'agent a déjà ouvert le span : seul le Collector les voit | `requetes-hostiles.mjs` (dont deux requêtes rejetées par Tomcat) puis la sentinelle : 0 sur Jaeger ; `FiltreUrlTelemetrieTest` ; `observabilite.test.mjs` |
| méthode HTTP inventée (`http.request.method_original`) | le Collector la remplace par `REDACTED` dès qu'elle existe | l'agent ne pose cet attribut que pour une méthode qu'il ne connaît pas (`http.request.method` vaut alors `_OTHER`), et il recopie ce que l'appelant a envoyé, par exemple les lettres du mot de passe | dans Jaeger, la méthode inventée donne un span `HTTP /error` en 405, avec `http.request.method` = `_OTHER` et `http.request.method_original` = `REDACTED` |
| ligne de commande de la JVM, chemin de `java`, nom de la machine | retirés de la ressource par `otel.resource.disabled.keys` | ils contiennent le dossier du compte et le nom du poste, et ne servent à aucune question | aucun `process.command_line`, `process.executable.path` ni `host.name` dans Jaeger |
| métriques et journaux par OTLP | `otel.logs.exporter=none` partout ; seul le parc exporte des métriques (`otel.metrics.exporter=otlp`), sans les métriques de la JVM (`otel.instrumentation.runtime-telemetry.enabled=false`) ni exemplaires (`otel.metrics.exemplar.filter=always_off`) ; les locations gardent `otel.metrics.exporter=none` ; le pipeline `metrics` du Collector est une liste blanche : il ne laisse passer que `parc.velos.disponibles`, venue du service `parc` et de la portée `hai913i.tp3.parc`, et seulement les points qui ont pour unique attribut `parc.station`, égal à l'un des six codes du parc ; le navigateur n'exporte que des traces | les journaux sont déjà dans des fichiers ; aucune question ne demande les métriques du pool de connexions, de l'exportateur ou des durées HTTP, que l'agent produit de lui-même ; un exemplaire joindrait à un point le TraceId d'une requête | le Collector a deux pipelines, `traces` et `metrics`, aucun pour les journaux ; dans `docker logs velos-collector`, chaque export de métriques compte `"metrics": 1, "data points": 6` ; Prometheus ne reçoit que ce qui a passé la liste blanche, et `interroger-prometheus.mjs` contrôle chaque étiquette de ses séries (§14) ; `lib-agent.test.mjs`, `observabilite.test.mjs` |
| bruit | aucune ligne pour un 400, 405, 406 ou 415, et aucun span manuel sur les contrôleurs, les dépôts ni le rapport | le span SERVER de l'agent porte déjà ces statuts, et le rapport est déjà découpé par l'agent autour de `parc.consolidation_indice` | `requetes-hostiles.mjs` : 22 requêtes, une seule ligne ajoutée à chaque journal |

### Ce qui reste collecté

Ce qui suit a été constaté dans Jaeger après `verifier-fonctionnel.mjs`, `requetes-hostiles.mjs`, les sept scénarios et des requêtes faites à la main (`POST /stations/<mot de passe>%2F/retrait` au parc, `GET /locations/<mot de passe>%5C` et une méthode inventée aux locations, des en-têtes `User-Agent`, `Host`, `X-Forwarded-For` et `Forwarded` piégés avec le mot de passe et l'adresse), en lisant tous les attributs des spans et de leur ressource.
On le garde. Le bonus D2 (§12) compare, sur une même trace, ce que l'agent envoie au Collector et ce que Jaeger en garde, et dit ce que ce masquage fait gagner et perdre.

- `client.address` et `network.peer.address`, seulement quand ils ont la forme d'une adresse IP (`127.0.0.1` ; `0:0:0:0:0:0:0:1`, c'est-à-dire `::1`, n'apparaît qu'avec `curl`, qui passe par IPv6), avec le port de l'appelant ; `server.address` seulement quand il vaut `localhost` ou `127.0.0.1`. Ce que les en-têtes piégés y mettaient vaut `REDACTED`, et `user_agent.original` n'existe plus dans Jaeger.
- sur les spans CLIENT des locations vers le parc : `url.full` (`http://localhost:8081/stations/ST-COMEDIE/retrait`), avec `server.address` et `server.port`. Le chemin y contient un code de station déjà validé par les locations ; le Collector ne touche pas `url.full`, ni côté JVM ni côté navigateur.
- `url.path` quand il est conforme, donc la référence d'une location (`/locations/L-0001/restitution`) et le code d'une station (`/stations/ST-COMEDIE/retrait`, y compris un code bien formé mais inconnu comme `ST-AILLEURS`), que l'on assume parce qu'ils sont aussi sur nos spans.
  Chaque requête hostile a son span SERVER, avec son statut (200, 400, 401, 404, 405, 406, 415). Celles que Tomcat rejette (`%2F`, `%5C`, `Host` mal formé) n'ont pas de route et ne passent pas par le filtre : ce qu'elles portent vaut `REDACTED` grâce au Collector, comme les chemins hostiles qui atteignent le filtre.
  On a compté dans la réponse brute de Jaeger, pour chacun des deux services : le mot de passe 0 fois, `Zx9` 0 fois, `ZX9VOLETANDEM` 0 fois, l'adresse 0 fois, `umontpellier` 0 fois, `%21` 0 fois, `%40` 0 fois, `motDePasse` 0 fois, `user_agent.original` 0 fois ; `REDACTED` 5 fois côté parc et 17 fois côté locations (chemins, `url.query`, méthode inventée, `server.address`, `client.address`).
- dans la ressource : `process.pid`, `os.type`, `os.description` et `os.version`, `host.arch`, `process.runtime.*` (version exacte du JDK), `service.instance.id`.
- sur les spans de la base : `db.user` (`sa`), `db.connection_string` (`h2:mem:`), et les requêtes SQL, paramétrées (`?`).
- dans le journal, quand le parc est injoignable : la ligne ERROR `location.echec` garde la pile, qui donne l'adresse du parc (`http://localhost:8081`).

Après `requetes-hostiles.mjs`, la sentinelle passe sur les journaux comme sur Jaeger (§8).

---

## 4. Versions

| Composant   | Version testée                           |
| ----------- | ---------------------------------------- |
| JDK         | **17.0.10** (testé aussi sur **21.0.5**) |
| Maven       | **3.9.6**                                |
| Spring Boot | **4.1.1** (Spring Framework 7)           |
| H2          | **2.4.240**, en mémoire                  |
| Node        | **22.18.0** · npm **10.9.3**             |
| Angular     | **21.2** · TypeScript **5.9**            |
| Vitest      | **4.1.11** · jsdom **29.1.1**            |
| Agent Java OpenTelemetry | **2.32.0** (`node resources/telecharger-agent.mjs`) |
| OpenTelemetry Collector  | **0.162.0**, distribution contrib (image Docker `otel/opentelemetry-collector-contrib` épinglée, pour le processeur `transform`) |
| Jaeger                   | **2.22.0** (image Docker épinglée)          |
| Prometheus               | **3.5.0** (image Docker `prom/prometheus:v3.5.0` épinglée, bonus D4) |
| Spoon                    | **11.5.0** (`spoon-core`, dans l'outil `outils/instrumenteur-spoon/` seulement, bonus D1 ; aucun service n'en dépend) |
| API OpenTelemetry Java   | **1.66.0** (BOM importé, aligné sur l'agent) · annotations **2.32.0** |
| `@opentelemetry/api`     | **1.9.1** (version exacte, la 1.10.0 bloquerait le SDK du navigateur) |
| `@opentelemetry/sdk-trace-web` | **2.12.1** (fournisseur de traces du navigateur) |
| `@opentelemetry/exporter-trace-otlp-http` | **0.223.2** (export OTLP/HTTP vers le Collector) |
| `@opentelemetry/resources` · `semantic-conventions` | **2.12.1** · **1.45.0** |
| `@opentelemetry/browser-instrumentation` | **0.11.0** (instrumentation de `fetch`, expérimentale) |

Les paquets OpenTelemetry du navigateur sont épinglés en version exacte, tous sur la ligne qui accepte l'API 1.9.1 : les versions plus récentes de l'exportateur, des ressources et de l'instrumentation exigent l'API 1.10, que `sdk-trace-web` 2.12 refuse.
Leur configuration tient dans un seul fichier, `frontend/src/app/core/observability/telemetry-bootstrap.ts`.

Java 17 est le minimum.
Node doit satisfaire `^20.19.0 || ^22.12.0 || ^24.0.0` (exigence d'Angular 21).

### Versions utilisées pour ce rendu

C'est sur cette machine que toute la validation du §8 a été jouée.

| Outil | Version |
| ----- | ------- |
| JDK | OpenJDK **21.0.5** (Eclipse Temurin, build 21.0.5+11-LTS) |
| Maven | **3.9.9** |
| Node · npm | **22.18.0** · **10.9.3** |
| Docker | **29.8.1** |
| Docker Compose | **v5.5.1** |
| Système | macOS **27.2** (build 26B123), processeur ARM |
| IDE | IntelliJ IDEA **2025.3.2** |

Avant de construire, on vérifie que sa propre machine convient :

```
node scripts/verifier-environnement.mjs
```

Le script lit la version de Java (17 ou plus), de Maven (3.9 ou plus), de Node (`^20.19 || ^22.12 || ^24`) et de npm (10 ou plus), vérifie que le démon Docker répond et que `docker compose` est en v2 ou plus, puis imprime une ligne `OK` ou `ECHEC` par outil.
Il rend 0 si tout est conforme, 1 sinon : si la suite échoue, on sait tout de suite si cela vient de la machine.

---

## 5. Construire

Depuis la racine `velos-tp3/` :

```
mvn -f parc/pom.xml clean package
mvn -f locations/pom.xml clean package
cd frontend && npm ci && cd ..
```

`npm ci` **et non** `npm install`.
`npm ci` reconstruit exactement l'arbre décrit par `package-lock.json`.

`mvn clean package` lance aussi les tests de chaque service (44 pour le parc, 76 pour les locations) : la construction échoue si l'un d'eux échoue.

Pour la chaîne d'observabilité, deux commandes de plus, une seule fois : la première télécharge l'agent Java OpenTelemetry à la racine (`opentelemetry-javaagent.jar`, non versionné), la seconde tire les images épinglées du Collector, de Jaeger et de Prometheus, puis les démarre.

```
node resources/telecharger-agent.mjs
docker compose -f observabilite/docker-compose.yml up -d
```

---

## 6. Démarrer

Il faut respecter l'ordre suivant car le service des locations appelle celui du parc.

```
# terminal 1 — le parc
node scripts/demarrer.mjs parc

# terminal 2 — les locations
node scripts/demarrer.mjs locations

# terminal 3 — l'interface web
cd frontend && npm start
```

Puis **http://localhost:4200**. `Ctrl-C` arrête chaque processus.

Tout argument supplémentaire passé à `demarrer.mjs` est transmis **tel quel** à la JVM, avant `-jar` :

```
node scripts/demarrer.mjs parc -Dparc.consolidation-ms=1200
```

Sous macOS, Linux et Git Bash, `sh scripts/demarrer.sh parc` fait la même chose.

### Avec la chaîne d'observabilité (étapes B1 à B4)

Le Collector, Jaeger et Prometheus tournent dans Docker ; l'agent OpenTelemetry s'attache aux deux JVM avec `--agent`, et le navigateur exporte ses propres traces.
L'ordre reste le même : la chaîne, puis le parc, puis les locations, puis l'interface web.

```
docker compose -f observabilite/docker-compose.yml up -d
# une seule fois
node resources/telecharger-agent.mjs
# vider les journaux d'une exécution précédente
rm -rf journaux
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
node resources/scenarios.mjs
# terminal 3
cd frontend && npm start
```

Puis, dans **http://localhost:4200**, cliquer « Louer » sur une station, puis « Rendre » sur la location ouverte, et enfin :

```
node scripts/controler-traces.mjs
node scripts/controler-correlation.mjs
```

Le Collector écoute sur **4317** (OTLP/gRPC, les deux JVM) et sur **4318** (OTLP/HTTP, le navigateur, avec un CORS limité à `http://localhost:4200`).
Les traces sont visibles sur **http://localhost:16686**, sous trois services : `parc`, `locations` et `velos-frontend`.
La jauge du parc est visible dans Prometheus sur **http://127.0.0.1:9095** (bonus D4, §14), qui n'écoute que sur la boucle locale.
Un clic sur « Louer » ou « Rendre » donne une seule trace, du geste du navigateur jusqu'aux requêtes SQL du parc.
Les contrôles du point B3 exigent un geste fait dans le navigateur : avec les seuls scénarios, `controler-traces.mjs` échoue et dit quoi faire.
Pour arrêter : `Ctrl-C` dans les trois terminaux, puis `docker compose -f observabilite/docker-compose.yml down`.

#### Corréler un journal et une trace (étape B4)

Avec `--agent`, chaque ligne du journal du métier porte le `trace_id` et le `span_id` du span dans lequel elle est écrite, dans le fichier `journaux/<service>.log` (champs JSON) comme dans la console (`trace_id=... span_id=...` en fin de ligne).
Sans agent, ces champs sont absents : aucune valeur n'est inventée.
À partir du seul TraceId d'une trace vue dans Jaeger, on retrouve ses lignes :

```
node examples/relier-journal-trace.mjs --journal journaux/locations.log --trace <trace_id>
```

`controler-correlation.mjs` demande à Jaeger la trace de chaque ligne et vérifie que le span de même TraceId et de même SpanId existe, que c'est celui de l'opération (`location.ouverture`, `location.restitution`, ou le span de la requête du parc pour `parc.mouvement_refuse`) et qu'il porte les mêmes valeurs.
Il imprime une ligne `location.cloturee` à côté de son span, la commande ci-dessus pour cette ligne, et le TraceId du dernier geste « Rendre » vu dans Jaeger.
Il faut vider `journaux/` avant de démarrer les services : une ligne d'une exécution sans agent, ou d'une trace effacée par un redémarrage de la chaîne (Jaeger garde les traces en mémoire), fait échouer le contrôle.

Côté navigateur, `geste.termine` et `geste.echec` portent le `trace_id` et le `span_id` du span du geste, visibles dans la console des outils de développement : le `trace_id` est celui de la trace du geste dans Jaeger.

---

## 7. Exercer l'application

Les scénarios et les contrôles viennent de la ressource **« TP3 — Scénarios et données de validation »** ; une fois `resources.zip` extraite (voir §0), ils sont dans `resources/`, et tout se lance depuis la racine :

```
# les sept scenarios, et leurs durées
node resources/scenarios.mjs
# 21 contrôles du socle fonctionnel
node resources/verifier-fonctionnel.mjs
# la sentinelle
node resources/verifier-confidentialite.mjs
```

`verifier-fonctionnel.mjs` s'appuie sur l'état **initial** du parc, donc lancez-le sur deux services fraîchement démarrés.
C'est aussi le contrôle à relancer **après** avoir instrumenté : instrumenter ne doit rien changer au comportement.
Les valeurs attendues sont dans `resources/ATTENDU.md`.

### Les scénarios avec la chaîne, et les scénarios ajoutés (étape C1)

On commence par les 21 contrôles, instrumentation comprise, sur deux services frais :

```
docker compose -f observabilite/docker-compose.yml up -d
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
node resources/verifier-fonctionnel.mjs
```

Puis `Ctrl-C` dans les deux terminaux, et la séquence suivante, **dans cet ordre**.
On redémarre la chaîne : Jaeger garde les traces en mémoire, et sans cela la liste des traces de `controler-traces.mjs` mêlerait celles de `verifier-fonctionnel.mjs` à celles des sept scénarios.

```
docker compose -f observabilite/docker-compose.yml down
docker compose -f observabilite/docker-compose.yml up -d
# sous cmd : rmdir /s /q journaux
rm -rf journaux
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
mkdir -p preuves/scenarios preuves/traces preuves/journaux
node resources/scenarios.mjs > preuves/scenarios/scenarios-fournis.txt
# avant les scénarios ajoutés : il compte les sept
node scripts/controler-journaux.mjs
# avant aussi, voir plus bas
node scripts/controler-traces.mjs > preuves/traces/controle-traces.txt
# scénarios 8 et 9
node scripts/scenarios-ajoutes.mjs
# étape C2, voir plus bas
node scripts/diagnostiquer.mjs
# Ctrl-C dans le terminal 1 (le parc), puis le scénario 10
node scripts/scenarios-ajoutes.mjs --parc-arrete
# terminal 1, le parc relancé
node scripts/demarrer.mjs parc --agent
node scripts/controler-correlation.mjs
node resources/verifier-confidentialite.mjs
cp journaux/*.log preuves/journaux/
```

Sous `cmd`, `mkdir` ne connaît pas `-p` et `cp` n'existe pas :

```
mkdir preuves\scenarios preuves\traces preuves\journaux
copy journaux\*.log preuves\journaux\
```

Pour arrêter à la fin : `Ctrl-C` dans les deux terminaux, puis `docker compose -f observabilite/docker-compose.yml down`.

Les scénarios 8 à 10 viennent à la suite des sept fournis.
Chacun a un but d'observation écrit, que `scripts/scenarios-ajoutes.mjs` imprime avec ce qu'il a observé :

| N° | Nom | But d'observation | Signal | Ce qu'il joue | Statuts attendus |
| -- | --- | ----------------- | ------ | ------------- | ---------------- |
| 8 | rapport à chaud, sur trois stations | la lenteur du rapport est la même à chaque station, et presque tout son temps est dans `parc.consolidation_indice` (service du parc), et non dans les lectures en base | trace | ouvrir à ST-COMEDIE, ST-ARCEAUX et ST-MOSSON, le rapport de chaque location, puis rendre chaque vélo à sa station de départ | 201 ×3, 200 ×3, 200 ×3 |
| 9 | restitution refusée par le parc, rattrapée, puis refusée par les locations | un échec à l'étape `depot_parc` causé par le parc, après lequel la location reste en cours et se rend à sa station de départ ; puis un refus causé par le seul service des locations, sans span du parc ; le service en cause se lit dans les mêmes champs, journal et trace | journal, trace | ouvrir à ST-TRIOLET, rendre à ST-PEYROU (hors service), rendre à ST-TRIOLET, rendre encore | 201, 503, 200, 409 |
| 10 | le parc arrêté | une panne et non un refus : même 503 qu'au scénario 4, mais le parc n'a pas répondu ; le journal le dit en ERROR avec la pile, la trace par une `ConnectException` sur le CLIENT et l'absence de tout span du parc ; pour le rapport, seule la trace le dit | journal, trace | le parc arrêté, ouvrir à ST-COMEDIE, puis le rapport de la dernière location du registre | 503, 503 |

Les scénarios 8 et 9 rendent chaque vélo à sa station de départ : le parc reste comme on l'a trouvé, et on peut les rejouer autant de fois qu'on veut, sur les mêmes services.

Pour chaque requête, le script retrouve sa trace dans Jaeger (celle dont le span SERVER des locations porte la bonne route et commence pendant la requête) et les lignes des deux journaux de même TraceId.
Il imprime le TraceId, le nombre de spans, la durée de la racine, nos spans du métier et les spans en erreur avec leurs attributs, puis les lignes de journal ; pour un rapport, la durée de `parc.consolidation_indice` et sa part (environ 510 ms sur 520, la durée varie d'une machine à l'autre).
Il vérifie enfin les statuts et que le but est visible : la consolidation fait au moins 80 % de chaque rapport (8) ; le refus du parc et celui des locations portent chacun leur `service_en_cause` et leur ligne `location.echec`, et le second ne traverse pas le parc (9) ; l'ouverture a sa ligne ERROR `parc_injoignable` avec sa pile et aucun span du parc, le rapport n'a aucune ligne de journal (10).
Code de sortie : 0 si tout est conforme, 1 sinon, 2 si les services ne sont pas dans l'état demandé (les deux démarrés pour 8 et 9, le parc arrêté et les locations démarrées pour 10), si Jaeger ne répond pas, ou si aucune requête n'a sa trace (Jaeger n'a pas reçu les spans : relancer plus tard ; la sortie conservée n'est alors pas remplacée).

Le scénario 8 est fait pour être joué **après** les sept fournis : le premier rapport sur des services neufs paie en plus le premier appel au dépôt des locations (environ 80 ms).
Après le scénario 10, relancer le parc : son état repart de zéro, ce qui ne gêne rien, puisqu'aucune location n'est en cours après les scénarios 8 et 9.

`controler-traces.mjs` passe avant les scénarios ajoutés : il contrôle la restitution la plus récente, et après le scénario 9 c'est la restitution refusée (6 spans, sans le parc), qui ne peut pas satisfaire les contrôles B1.
Ses six contrôles B3 demandent en plus un geste fait dans le navigateur (voir §6) ; sans lui, ils échouent et le script le dit.
Sa liste des traces de requêtes donne le TraceId de chacun des sept scénarios fournis : sur une chaîne redémarrée, elle compte **9 traces**.
Avant de jouer, `resources/scenarios.mjs` vérifie que les deux services répondent : un `GET /stations` aux locations (qui appellent le parc, donc une trace sur deux services) et un `GET /stations` au parc (une trace sur un service).
Viennent ensuite les sept scénarios, une requête et donc une trace chacun, dans l'ordre : `GET /stations` (1), quatre `POST /locations` (2 à 5), le rapport (6) et la restitution (7).
`demarrer.mjs` ne fait qu'ouvrir une connexion sur le port, sans requête HTTP : il ne laisse aucune trace.
Les traces écrites au démarrage des services (création des tables, données initiales) n'ont pas de span SERVER : elles sont comptées à part, comme bruit de démarrage.
Les TraceId des scénarios 8 à 10 sont dans la sortie de `scenarios-ajoutes.mjs`.

Les sorties sont conservées dans `preuves/` : `scenarios/` (les sept fournis, et les fichiers `scenarios-ajoutes.txt` et `scenario-parc-arrete.txt` que le script écrit lui-même, remplacés à chaque exécution), `traces/`, `journaux/` et `diagnostics/` (étape C2, ci-dessous).
Ce dossier n'est pas versionné : ses TraceId et ses heures changent à chaque exécution.
Sous PowerShell 5, `>` écrit en UTF-16 : préférer `cmd` ou PowerShell 7 pour les redirections.

### Diagnostiquer la lenteur et l'échec (étape C2)

`scripts/diagnostiquer.mjs` répond à Q1 (où passe le temps du rapport) et à Q2 (quel service est à l'origine d'un échec) avec des nombres tirés de la télémétrie.
Il joue des requêtes dont on connaît la réponse, retrouve leur trace dans Jaeger et leurs lignes dans les deux journaux, calcule ses conclusions et dit si elles sont établies.

Depuis une chaîne fraîche :

```
docker compose -f observabilite/docker-compose.yml up -d
# sous cmd : rmdir /s /q journaux
rm -rf journaux
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
# d'abord, voir plus bas
node resources/scenarios.mjs
node scripts/diagnostiquer.mjs
# ajoute un refus 409 du parc
node scripts/diagnostiquer.mjs --avec-409
# <TraceId> : celui d'un rapport, lu dans la sortie
node examples/lire-trace.mjs --trace <TraceId>
node resources/verifier-confidentialite.mjs --journaux preuves/diagnostics
```

Dans la séquence du C1, il vient juste après les scénarios 8 et 9, avant l'arrêt du parc (voir plus haut) ; il rejoue sans rien changer au parc, puisque chaque vélo est rendu à sa station de départ.
Les sept scénarios passent d'abord pour une raison mesurée : sur des services neufs, le premier rapport paie la première exécution de `LocationJpa.countByCodeDepart` ; les lectures en base y font alors environ 15 à 17 % du rapport au lieu de 1 à 2 %, et le diagnostic refuse de conclure (code 1).
`lire-trace.mjs` sert de recoupement : sur un rapport, il doit donner la même durée de racine et de `parc.consolidation_indice`.
La sentinelle parcourt `preuves/diagnostics/` (les `.txt` et les `.json`), puis les spans de Jaeger.

| Cas | Ce qu'il joue | Statuts attendus | Établi si |
| --- | ------------- | ---------------- | --------- |
| lenteur (Q1) | ouvrir à ST-COMEDIE et ST-MOSSON, qui n'ont pas le même nombre de vélos (5 et 2 après les sept scénarios, 6 et 2 sur des services neufs), le rapport de chacune, puis rendre chaque vélo à sa station de départ | 201 ×2, 200 ×2, 200 ×2 | pour chaque rapport, la seule opération dominante est `parc.consolidation_indice` et fait au moins 80 % ; les lectures en base (dépôt, ORM et SQL) font moins de 5 % ; aucun enfant de la consolidation ne se termine après `parc.velos_lus` ; la somme des temps propres vaut la racine à 1 ms près ; et le temps après `parc.velos_lus` est le même pour les deux nombres de vélos, à 10 % près |
| échec causé par le parc (Q2) | ouvrir à ST-PEYROU (hors service) | 503 | l'origine calculée dans la trace est `parc`, comme le `location.service_en_cause` du journal ; `location.echec` et `parc.mouvement_refuse` retrouvent chacune leur span |
| échec causé par les locations (Q2) | ouvrir avec un mauvais mot de passe | 401 | l'origine est `locations`, comme dans le journal ; `location.echec` retrouve son span |
| refus du parc, avec `--avec-409` | ouvrir à ST-GARE (sans vélo) | 409 | l'origine est `parc`, alors que le SERVER du parc reste UNSET |

Ce qui est calculé :

- le **temps propre** d'un span : sa durée moins l'union des intervalles de ses enfants, rognés à ses bornes ; il n'est jamais négatif ;
- la **couche** d'un span, d'après son tracer : `io.opentelemetry.tomcat-10.0` (HTTP serveur, contrôleur compris, car Spring MVC n'a pas de span à lui), `java-http-client` (client HTTP), `spring-data-1.8` (dépôt), `hibernate-6.0` (ORM), `jdbc` (SQL), `hai913i.tp3.*` et l'instrumentation des annotations (métier, span manuel) ;
- la **répartition** : la somme des temps propres par service et par couche, sous la racine (le premier SERVER des locations) ;
- les **opérations dominantes** : les spans par temps propre décroissant, jusqu'à cumuler 80 % de la racine ;
- la **décomposition** de `parc.consolidation_indice` autour de l'instant de son événement `parc.velos_lus` : la lecture, ce qui suit, ses lectures en base, et le nombre d'enfants qui se terminent après l'événement (un enfant à cheval sur l'événement compte) ;
- la **vue de l'agent seul** : on retire nos spans manuels et on rattache leurs enfants au grand-parent ; la dominante devient alors le SERVER `GET /stations/{code}/indice-rotation` du parc, qui dit où passe le temps mais pas ce que fait le code ;
- l'**origine d'un échec** : le span en ERROR le plus profond qui n'a aucun descendant en ERROR (le plus tôt à égalité) ; si c'est un CLIENT avec un SERVER enfant d'un autre service, c'est ce service (le cas du 409, où le SERVER du parc reste UNSET mais porte `parc.mouvement_refuse`) ; un CLIENT sans SERVER enfant désigne le service appelé, injoignable ; sinon, le service du span ;
- les **preuves** d'un échec : chaque ligne `location.echec` et `parc.mouvement_refuse` de la trace, appariée au span de même TraceId et de même SpanId, le service en cause déclaré, l'origine calculée, leur accord, et les enfants de `location.ouverture` dans l'ordre, avec leur statut.

Sur une exécution de référence, chaque rapport dure de 510 à 520 ms environ ; `parc.consolidation_indice` y a 97 à 98 % du temps propre, les lectures en base 1 à 2 % environ, et environ 500 ms s'écoulent après `parc.velos_lus` sans aucun span enfant, avec 5 vélos (ST-COMEDIE après les sept scénarios) comme avec 2 (les durées varient d'une machine à l'autre).

Code de sortie : 0 si les deux conclusions sont établies, 1 sinon, 2 si les services ne sont pas démarrés, si Jaeger ne répond pas, ou s'il n'a la trace d'aucune requête (Collector arrêté : relancer plus tard ; les preuves conservées ne sont alors pas remplacées).

Fichiers produits, remplacés à chaque exécution, dans `preuves/diagnostics/` :

- `lenteur.txt` : les requêtes jouées et leur TraceId, l'arbre de chaque rapport (durée, part, temps propre, couche, service, événements avec leur décalage), la répartition, les dominantes, la décomposition, la vue de l'agent seul, et la conclusion ;
- `echec.txt` : pour chaque échec, l'arbre, l'origine et sa raison, ce que déclare le journal, les lignes appariées, les enfants de `location.ouverture`, et la conclusion ;
- `traces/<traceId>.json` : la réponse de Jaeger pour chaque trace analysée, sans les attributs `exception.message` et `exception.stacktrace`.

Rien n'y recopie le corps d'une requête, le message d'une exception ni sa pile : on n'écrit que les attributs du métier, et le script refuse d'écrire si une sortie contenait le mot de passe ou l'adresse du jeu d'essai.
Le script imprime aussi un résumé, avec le TraceId de chaque requête analysée.

Deux options analysent une trace déjà enregistrée, sans rien jouer ni rien écrire (code 2 si la trace est introuvable) :

```
node scripts/diagnostiquer.mjs --trace <traceId>
node scripts/diagnostiquer.mjs --fichier preuves/diagnostics/traces/<traceId>.json
```

`--fichier` se passe de Jaeger : il relit la réponse conservée, et les journaux s'ils sont là. `--jaeger <url>` donne une autre adresse de Jaeger.

Pour Q3 (combien de locations ouvertes, depuis quelles stations, pour quels montants), le script ne calcule aucun bilan.
Ce que la télémétrie permet d'en dire : chaque ouverture réussie écrit une ligne `location.ouverte` (référence, station de départ) et chaque restitution une ligne `location.cloturee` (stations, durée, montant), avec les mêmes valeurs sur les spans `location.ouverture` et `location.restitution` ; on peut donc compter et additionner à partir de ces lignes.
Ce qu'elle ne permet pas de dire : un total sûr dans la durée. Les journaux ne couvrent que ce qui a été écrit depuis qu'on les a vidés, Jaeger perd ses traces à chaque redémarrage de la chaîne, et compter des lignes une à une n'est pas une agrégation, ce qui sera le rôle d'une métrique (partie D). Les ouvertures refusées (`location.echec`) ne sont pas des locations et ne se comptent pas.

---

## 8. Tests et validation

| Composant | Commande | Tests |
| --------- | -------- | ----- |
| parc | `mvn -f parc/pom.xml test` | 44 |
| locations | `mvn -f locations/pom.xml test` | 76 |
| frontal | `cd frontend && npm test -- --watch=false && cd ..` | 40, en 5 fichiers |
| scripts | `node --test scripts/test/*.test.mjs` | 217 |
| outil Spoon (bonus D1) | `mvn -f outils/instrumenteur-spoon/pom.xml test` | 24 |

Les 217 tests de scripts supposent l'agent téléchargé (`node resources/telecharger-agent.mjs`, §0) : sans lui, 213 passent et 4 sont sautés (`lib-agent.test.mjs`), sans échec.
Les 24 tests de l'outil Spoon (§15) lisent un petit module d'essai (`src/test/resources/essais/`) : ni les services ni Maven ne sont appelés.
Les tests des services ne demandent ni réseau ni base externe.
`ServiceLocationsTest` n'utilise même pas Spring : le parc y est remplacé par un double de quelques lignes, et l'horloge par une horloge à pas fixe.
Dans un terminal, `npm test` seul reste en mode surveillance après le premier passage ; `--watch=false` le fait s'arrêter, avec un code de sortie qui dit si les tests passent.

### Valider l'ensemble (étape C3)

On rejoue tout, dans cet ordre, depuis la racine, après la construction du §5.
Chaque commande est suivie du résultat qu'elle doit donner.

```
mvn -f parc/pom.xml test
mvn -f locations/pom.xml test
cd frontend && npm test -- --watch=false && cd ..
node --test scripts/test/*.test.mjs
docker compose -f observabilite/docker-compose.yml down
docker compose -f observabilite/docker-compose.yml up -d
# sous cmd : rmdir /s /q journaux
rm -rf journaux
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
# terminal 3, à la racine
node resources/verifier-fonctionnel.mjs
# toujours dans le terminal 3, puis « Louer » et « Rendre » dans http://localhost:4200
cd frontend && npm start
# terminal 4, à la racine
node scripts/requetes-hostiles.mjs
node resources/verifier-confidentialite.mjs
node resources/verifier-confidentialite.mjs --journaux preuves
```

| Commande | Résultat attendu |
| -------- | ---------------- |
| `mvn -f parc/pom.xml test` | `Tests run: 44, Failures: 0, Errors: 0`, puis `BUILD SUCCESS` |
| `mvn -f locations/pom.xml test` | `Tests run: 76, Failures: 0, Errors: 0`, puis `BUILD SUCCESS` |
| `npm test -- --watch=false` | `Test Files 5 passed (5)`, `Tests 40 passed (40)` |
| `node --test scripts/test/*.test.mjs` | `# pass 217`, `# fail 0` (sans l'agent : `# pass 213`, `# skipped 4`) |
| `docker compose ... down`, puis `up -d` | `velos-jaeger`, `velos-collector` et `velos-prometheus` démarrés, Jaeger et Prometheus vides |
| `demarrer.mjs parc --agent`, `locations --agent` | une ligne `demarrage du service ... avec l'agent OpenTelemetry`, puis le service écoute sur 8081 et 8080 |
| `verifier-fonctionnel.mjs` | `OK : le socle fonctionnel est conforme (21 contrôles).` |
| `npm start`, puis un geste | la page sur http://localhost:4200 ; « Louer » ouvre une location, « Rendre » la clôt, chacun en une trace sous `velos-frontend` |
| `requetes-hostiles.mjs` | 22 lignes `OK`, une par requête (dont quatre rejetées par Tomcat en 400 : `%2F`, `%5C` et deux `Host` piégés), puis 2 lignes `OK` pour les journaux, chacun avec une seule ligne ajoutée (`location.echec` motif `abonne_refuse`, `parc.mouvement_refuse` station `inconnue`), et enfin `OK : 22 requêtes hostiles, rien de saisi n'est ressorti.` |
| `verifier-confidentialite.mjs` | `journaux/locations.log`, `journaux/parc.log`, puis les services `parc` et `locations` de Jaeger, à 0 partout, et `OK : 4 source(s) inspectée(s).` ; après le geste du navigateur, le service `velos-frontend` s'y ajoute (5 sources) |
| `verifier-confidentialite.mjs --journaux preuves` | sur une copie fraîche, `preuves/` n'existe pas encore : le script le dit, n'inspecte que Jaeger et rend `OK : 2 source(s) inspectée(s).` ; après la séquence du §7, les 13 fichiers de `preuves/` sont à 0 partout, et `OK : 15 source(s) inspectée(s).` (une de plus avec `velos-frontend`) ; après la comparaison du §12, les 11 fichiers de `preuves/collector/` s'y ajoutent, à 0 eux aussi (`OK : 26 source(s) inspectée(s).`) ; après l'observation du §13, `preuves/metriques/disponibilites.txt` aussi (`OK : 27 source(s) inspectée(s).`) ; après `interroger-prometheus.mjs` (§14), `preuves/metriques/prometheus.txt` et `prometheus-series.json` aussi (`OK : 29 source(s) inspectée(s).`) ; après `instrumenter-spoon.mjs` et `comparer-spoon.mjs` (§15), les neuf fichiers texte et JSON de `preuves/spoon/` aussi (`<service>-regle.txt`, `<service>-regle.json`, `<service>-naif.txt`, `<service>-verification.txt` et `comparaison.txt` ; la sentinelle ne lit pas les `.diff`), soit `OK : 38 source(s) inspectée(s).` |

Le point de contrôle de chaque étape se rejoue avec sa commande :

| Point de contrôle | Commande | Résultat attendu |
| ----------------- | -------- | ---------------- |
| A0, C3.1 | `node resources/verifier-fonctionnel.mjs` | 21 contrôles OK, sur deux services frais |
| A2 | `node scripts/controler-journaux.mjs` | OK, juste après les sept scénarios, sur des journaux vidés (§7) |
| A3, C3.3 | `node scripts/requetes-hostiles.mjs`, puis la sentinelle sur `journaux` et sur `preuves` | aucune saisie dans une réponse ni dans un journal ; la sentinelle ne trouve ni mot de passe, ni fragment, ni nom de champ, ni adresse |
| B1 à B3 | `node scripts/controler-traces.mjs` | OK après les sept scénarios et un geste « Louer » puis « Rendre » dans le navigateur (§6) |
| B4 | `node scripts/controler-correlation.mjs` | chaque ligne retrouve son span de même TraceId et de même SpanId (§6) |
| C1 | `node scripts/scenarios-ajoutes.mjs`, puis `--parc-arrete` | code 0 : statuts conformes et but d'observation visible pour 8, 9 et 10 (§7) |
| C2 | `node scripts/diagnostiquer.mjs` | code 0 : Q1 et Q2 établies, preuves dans `preuves/diagnostics/` (§7) |
| C3.2 | les quatre commandes de test ci-dessus | 44, 76, 40 et 217 tests, aucun échec |
| D2 (bonus) | `node scripts/comparer-collector.mjs`, le Collector en mode de comparaison (§12) | code 0 : sur les cinq traces, chaque effet attendu du masquage est observé, le reste est identique, autant de spans des deux côtés ; preuves dans `preuves/collector/` |
| D3 (bonus) | `node scripts/observer-disponibilites.mjs`, la chaîne lancée et les deux services démarrés avec `--agent` (§13) | code 0 en 40 s environ : à chaque lecture, la jauge égale `velosDisponibles` de `GET /stations` pour les six stations, `ST-MOSSON` passe de 3 à 0 puis revient à 3, la septième ouverture reçoit 409 ; preuve dans `preuves/metriques/disponibilites.txt` |
| D4 (bonus) | `node scripts/interroger-prometheus.mjs`, la chaîne lancée, le parc démarré avec `--agent`, et `observer-disponibilites.mjs` joué moins de dix minutes avant (§14) | code 0 en quelques secondes : la cible `collector` est `up`, `parc_velos_disponibles` égale `GET /stations` pour les six stations, `count` vaut 6 pour une seule instance, la suite de `ST-MOSSON` passe de 3 à 0 puis revient à 3, chaque étiquette est dans la liste blanche ; preuves dans `preuves/metriques/prometheus.txt` et `prometheus-series.json` |
| D1 (bonus) | `node scripts/instrumenter-spoon.mjs tous`, puis `node scripts/comparer-spoon.mjs`, la chaîne lancée et les ports 8080 et 8081 libres (§15) | code 0 pour chacun : les copies transformées se construisent avec 44 et 76 tests réussis, la vérification par le modèle les trouve identiques à l'original une fois retirées les annotations de la règle, les sources d'origine restent intactes ; au rejeu, chaque requête garde son statut, aucun span ne disparaît, les spans ajoutés sont ceux attendus ; preuves dans `preuves/spoon/` |

Pour finir : `Ctrl-C` dans les terminaux 1, 2 et 3 (le terminal 4 n'a rien qui tourne), puis `docker compose -f observabilite/docker-compose.yml down`.

### Essayer une copie fraîche

Pour vérifier qu'un tiers reconstruit le projet avec ce seul README, on repart de zéro dans un autre dossier :

```
git clone https://github.com/payton07/Velos.git velos-tp3
# extraire resources.zip et examples.zip à côté de velos-tp3/ (§0)
cd velos-tp3
node scripts/verifier-environnement.mjs
mvn -f parc/pom.xml clean package
mvn -f locations/pom.xml clean package
cd frontend && npm ci && cd ..
node resources/telecharger-agent.mjs
```

Puis la séquence « Valider l'ensemble » ci-dessus, à partir de `docker compose ... down`.
Les ports 8080, 8081, 4200, 4317, 4318, 9095 et 16686 doivent être libres : arrêter d'abord une autre copie du projet.

---

## 9. Ce que vous pouvez modifier

**Tout**, sauf le comportement fonctionnel.
Les 21 contrôles de `verifier-fonctionnel.mjs` doivent continuer à passer, et les tests fournis aussi.
Si vous jugez qu'une modification fonctionnelle est nécessaire, c'est peut-être vrai, mais il faut alors le justifier.

---

## 10. Problèmes courants

### `Cannot read properties of null (reading 'edgesOut')`
Ce message vient du résolveur de npm 10.9.3 : il tombe en résolvant l'ensemble des dépendances de pair de `vitest`.

Le projet livre un **`.npmrc`** qui active le mode de résolution *hérité* (`legacy-peer-deps=true`), et c'est dans ce mode que `package-lock.json` a été produit.
`npm ci` (comme `npm install`) fonctionnent donc **tels quels**, à condition de les lancer depuis `frontend/`, là où ce fichier se trouve.

Si vous supprimez `.npmrc`, `npm ci` refusera le verrou (« *can only install packages when your package.json and package-lock.json are in sync* »).

### Le premier `npm test` échoue en 60 s, sans exécuter un seul test

```
Error: [vitest-pool]: Failed to start forks worker for test files ...spec.ts
Caused by: Error: [vitest-pool-runner]: Timeout waiting for worker to respond
 Test Files  no tests     Duration  60.09s
```

Ce n'est pas vos tests qui échouent, mais c'est plutôt le **lanceur** (*runner*) qui n'arrive même pas à démarrer.
Lors du premier lancement, `ng test` build l'application (environ 20 secondes), puis Vitest tente d'ouvrir un processus par fichier de test.
Comme le dossier `node_modules` vient d'être écrit, votre antivirus est souvent en train de l'analyser, ce qui ralentit considérablement l'opération.
Vitest finit par abandonner au bout de 60 secondes ; il s'agit d'une limite fixe du paquet qu'aucune option de configuration ne permet de modifier.

**Relancez simplement `npm test`.**
La deuxième exécution profitera d'un cache chaud et se terminera en quelques secondes.
Si le problème persiste à chaque premier lancement, travaillez depuis un chemin de dossier plus court (voir ci-dessous).

### Le port 8080 ou 8081 est déjà occupé

`demarrer.mjs` refuse de démarrer plutôt que de laisser deux JVM se disputer le port.

Sous Windows :

```
netstat -ano | findstr :8080
taskkill /F /PID <le PID affiché>
```

### Les accents sont remplacés par des caractères bizarres
Les scripts de démarrage imposent déjà `-Dfile.encoding=UTF-8`.
Si vous lancez `java -jar` à la main sous Windows, ajoutez-le, ainsi que `-Dsun.stdout.encoding=UTF-8`.

### Sous Windows, travaillez depuis un chemin court

Extrayez l'archive dans un dossier comme `C:\tp3`.
Les chemins de `node_modules/` et de `target/` sont profonds, et la limite historique de 260 caractères de Windows est vite atteinte.
Les symptômes sont alors déroutants et sans rapport apparent avec la cause.

### Le navigateur n'affiche rien, ou « injoignable »
Les deux services dorsaux doivent écouter **avant** que la page ne charge.
L'interface distingue et affiche trois catégories d'échec : `injoignable` (personne n'a répondu), `refus-du-service` (le service a
répondu, et il a dit non) et `inattendu`.
La première se corrige en démarrant le service ; la deuxième se lit dans le message.
`injoignable` peut aussi venir du CORS : si le service des locations n'autorise pas l'en-tête `traceparent`, le navigateur refuse d'envoyer la requête (la console le dit : « blocked by CORS policy »).
L'autorisation est dans `ConfigurationCors` du service des locations.

### Deux traces au lieu d'une, et aucune erreur
Le geste du navigateur et la requête reçue par les locations sont dans deux traces différentes.
Trois causes possibles, à chercher dans l'onglet réseau du navigateur :

1. **aucun span de requête côté navigateur, aucun `traceparent`** : le transport n'est pas celui qui est instrumenté. Le frontal doit garder `provideHttpClient(withFetch())` (`app.config.ts`) ; sans `withFetch()`, Angular passe par XHR.
2. **un span de requête côté navigateur, mais pas d'en-tête `traceparent`** : l'instrumentation ne propage pas vers une autre origine sans autorisation. L'adresse des locations doit figurer dans `propagateTraceHeaderCorsUrls` (`telemetry-bootstrap.ts`).
3. **l'en-tête est présent, mais la requête est bloquée** : le contrôle préalable des locations n'admet pas `traceparent` (voir la section précédente).

Si la première requête d'un geste est dans la trace mais pas les suivantes, le contexte du geste a été perdu après un `await` : chaque requête doit partir dans `geste.dans(...)` (`parc-store.ts`).

### Le navigateur n'exporte rien
Le Collector doit tourner et publier le port 4318, et répondre au contrôle préalable de l'origine `http://localhost:4200` (bloc `cors` de `observabilite/otel-collector-config.yaml`).

### `controler-journaux.mjs` ou `controler-traces.mjs` échoue après les scénarios ajoutés
Il compte exactement les événements des sept scénarios fournis : les scénarios 8 à 10 en ajoutent, et le diagnostic de l'étape C2 aussi.
Le lancer avant `scenarios-ajoutes.mjs` et `diagnostiquer.mjs` (voir §7), ou le relancer sur des journaux vidés et des services frais.
De même, `controler-traces.mjs` échoue sur les contrôles B1 juste après le scénario 9 : la dernière restitution est alors celle qui a été refusée. Un geste « Rendre » dans le navigateur, ou une nouvelle exécution des sept scénarios, lui redonne une restitution complète.

### `diagnostiquer.mjs` rend 1 sur des services neufs
Le premier rapport après le démarrage paie la première exécution de `LocationJpa.countByCodeDepart` : les lectures en base dépassent alors 5 % du rapport, et la conclusion sur la lenteur n'est pas établie (`lenteur.txt` dit laquelle des conditions manque).
Jouer d'abord `node resources/scenarios.mjs`, ou relancer le diagnostic une seconde fois.
S'il rend 2 avec « Jaeger n'a pas reçu les spans », le Collector est arrêté ou en retard : le relancer, puis relancer le diagnostic.

### `trace_id` absent du journal
Le service a été lancé sans `--agent` : c'est l'agent qui fournit le `trace_id` et le `span_id` au journal.
Si une seule ligne n'en porte pas, elle a été écrite hors de la portée d'un span, par exemple dans le `catch` d'un `try` avec ressource, où la portée est déjà fermée.
Si `controler-correlation.mjs` échoue parce que des lignes plus anciennes n'en portent pas, vider `journaux/` et redémarrer les services.

### `comparer-collector.mjs` rend 2
Avec « Rien reçu sur 127.0.0.1:4319 », le Collector est en mode normal : le pipeline `traces/avant` n'existe pas, et l'avant ne peut pas arriver. Activer le mode de comparaison (§12), relancer, puis revenir au mode normal.
Si le mode est actif et que rien n'arrive quand même, le conteneur n'atteint pas l'adresse d'écoute : sur Docker Desktop (macOS), `host.docker.internal` atteint bien `127.0.0.1` de l'hôte ; ailleurs (sous Linux, ce qu'on n'a pas essayé), relancer avec `--ecoute 0.0.0.0`, qui ouvre le port 4319 sur toutes les interfaces de la machine le temps de la comparaison.
Avec « impossible d'écouter », le port 4319 est déjà pris, souvent par une comparaison encore en cours.
Avec « trace(s) absente(s) d'un côté », Jaeger n'avait pas encore rangé la trace au bout de 10 s : relancer.
Dans tous ces cas, les preuves d'une exécution précédente ne sont pas remplacées.

### La jauge n'apparaît pas
`observer-disponibilites.mjs` rend 2 avec « aucun point de parc.velos.disponibles lu », ou `docker logs velos-collector` ne montre aucune ligne `-> Name: parc.velos.disponibles`.
Le parc doit tourner avec `--agent` : sans agent, la jauge n'enregistre rien. Il doit aussi venir d'un jar reconstruit après D3 (`mvn -f parc/pom.xml clean package`) ; l'ancien n'a pas de jauge.
Le Collector ne relit sa configuration qu'au démarrage : après un changement de `otel-collector-config.yaml`, le recréer (`docker compose -f observabilite/docker-compose.yml up -d --force-recreate --no-deps collector`).
Le premier export part 5 s après le démarrage du parc : attendre quelques secondes avant de lire.
Si les journaux du Collector montrent `"metrics": 0` ou aucune ligne `Metrics`, le filtre a tout jeté : vérifier que le nom de la jauge, le nom du service, la portée et la liste des six codes n'ont pas changé (une station ajoutée au parc doit être ajoutée au filtre, §13).

### Le port 9095 est déjà occupé
`docker compose ... up -d` échoue sur `velos-prometheus` avec « port is already allocated » : une autre copie du projet tourne encore, ou un autre outil a pris 9095.
On a choisi 9095 et non 9090, le port habituel de Prometheus, parce qu'un autre Prometheus de la machine l'occupe souvent ; et on ne le publie que sur `127.0.0.1`.
Sous macOS ou Linux, `lsof -nP -iTCP:9095 -sTCP:LISTEN` dit qui l'occupe ; sous Windows, `netstat -ano | findstr :9095`.
Pour un autre port, changer la publication de `prometheus` dans `docker-compose.yml` et `URL_PROMETHEUS` dans `scripts/lib.mjs`.

### `interroger-prometheus.mjs` rend 2
Avec « le parc n'écoute pas », démarrer le parc avec `--agent`.
Avec « la cible collector n'est pas up », Prometheus n'atteint pas `collector:8889` : le Collector est arrêté ou en train d'être recréé (`docker ps`), ou il a été lancé avec une configuration sans l'exportateur `prometheus`. Relancer `docker compose -f observabilite/docker-compose.yml up -d`, attendre 10 s, relancer le script.
Après une modification de `otel-collector-config.yaml`, le Collector ne la relit pas de lui-même : `docker compose -f observabilite/docker-compose.yml up -d --force-recreate --no-deps collector`.
Avec « aucune série parc_velos_disponibles », voir « La jauge n'apparaît pas » ci-dessus : ce qui n'atteint pas le Collector n'atteint pas Prometheus non plus.
Avec « Prometheus ou le parc ne répond pas », le conteneur `velos-prometheus` est arrêté : `docker logs velos-prometheus`. S'il dit `permission denied` sur `/prometheus`, le `tmpfs` du compose a perdu ses options `uid=65534,gid=65534` : l'image tourne sous `nobody`, qui ne peut pas écrire dans un `tmpfs` laissé à `root`.

### Prometheus montre encore les valeurs d'un parc arrêté
C'est attendu, pendant une minute.
Le Collector garde la dernière valeur de chaque série tant qu'elle n'a pas reçu de point depuis `metric_expiration` (1 min), et Prometheus continue de la lire.
On l'a mesuré : le parc arrêté, `count(parc_velos_disponibles)` vaut encore 6 pendant 61 s, puis la requête ne rend plus rien (au relevé suivant, à 66 s), `target_info` aussi ; `up` reste à 1, puisque c'est le Collector que lit Prometheus, et il tourne.
Une valeur de cette minute n'est donc pas une preuve que le parc tourne : `GET /stations` du parc, ou l'absence de nouveaux points, le dit.
Le Collector arrêté, en revanche, se voit tout de suite : `up{job="collector"}` passe à 0 et la cible est `down` (« no such host » pour `collector`), et la jauge disparaît.

### De nouvelles séries après un redémarrage du parc
Chaque démarrage du parc tire un nouveau `service.instance.id`, qui devient l'étiquette `instance` : ce sont six nouvelles séries, pas les mêmes qui continuent.
Pendant la minute où l'ancienne instance n'a pas encore expiré, `count by (instance) (parc_velos_disponibles)` rend deux instances de 6 séries chacune.
`interroger-prometheus.mjs` attend alors jusqu'à 75 s que l'ancienne disparaisse (on l'a vu attendre 43 s), puis contrôle la seule instance restante.
Le creux de `ST-MOSSON` n'est cherché que sur cette instance : après un redémarrage, il faut rejouer `observer-disponibilites.mjs`, sinon le script rend 1 (« aucun creux »).
Recréer `velos-prometheus` (un `down`, par exemple) efface tout l'historique : son stockage est en mémoire, comme celui de Jaeger.

---

## 11. Arborescence

```
velos-tp3/
|-- parc/                 service du parc (port 8081)
|   `-- src/main/java/hai913i/tp3/parc/
|-- locations/            service des locations (port 8080)
|   `-- src/main/java/hai913i/tp3/locations/
|-- frontend/             interface web Angular (port 4200)
|   `-- src/app/
|-- observabilite/
|   |-- docker-compose.yml          le Collector, Jaeger et Prometheus (D4), images épinglées
|   |-- otel-collector-config.yaml  réception OTLP (4317, 4318), masquage, lots, export vers Jaeger ; liste blanche des métriques (D3), page Prometheus sur 8889 (D4)
|   |-- prometheus.yml              bonus D4 : une seule cible, collector:8889, toutes les 5 s
|   |-- docker-compose.comparaison.yml  bonus D2 : surcharge du seul Collector, mode de comparaison
|   `-- otel-collector-comparaison.yaml  bonus D2 : pipeline traces/avant, sans masquage, vers le port 4319
|-- scripts/
|   |-- demarrer.mjs           demarre un service, au premier plan (--agent : avec l'agent)
|   |-- demarrer.sh            la même chose, pour sh
|   |-- verifier-environnement.mjs  versions de Java, Maven, Node, npm, Docker
|   |-- controler-journaux.mjs      point de contrôle A2
|   |-- requetes-hostiles.mjs       point de contrôle A3 : requêtes piégées
|   |-- controler-traces.mjs        points de contrôle B1 à B3
|   |-- controler-correlation.mjs   point de contrôle B4
|   |-- scenarios-ajoutes.mjs  les scénarios 8 à 10, leurs traces et leurs lignes de journal
|   |-- diagnostiquer.mjs      le diagnostic de la lenteur et de l'échec (étape C2)
|   |-- comparer-collector.mjs la même trace avant et après le Collector (bonus D2)
|   |-- observer-disponibilites.mjs la jauge des vélos disponibles, lue dans le Collector (bonus D3)
|   |-- interroger-prometheus.mjs   la même jauge, lue dans Prometheus, et ses étiquettes (bonus D4)
|   |-- instrumenter-spoon.mjs la règle R-D1 appliquée par Spoon, copies construites et testées (bonus D1)
|   |-- comparer-spoon.mjs     les mêmes requêtes avant et après la transformation (bonus D1)
|   |-- lib.mjs                fonctions communes, dont les options de l'agent
|   `-- test/                  les tests des scripts (node --test)
|-- journaux/             (produit, non versionné) parc.log et locations.log, en JSON
|-- preuves/              (produit, non versionné) sorties des scénarios, des contrôles et des diagnostics
|   |-- scenarios/  traces/  journaux/
|   |-- diagnostics/      lenteur.txt, echec.txt, traces/<traceId>.json
|   |-- collector/        comparaison.txt, <traceId>.avant.json, <traceId>.apres.json
|   |-- metriques/        disponibilites.txt, prometheus.txt, prometheus-series.json
|   `-- spoon/            <service>.diff, -regle.txt et .json, -naif.txt, -verification.txt, comparaison.txt
|-- outils/
|   `-- instrumenteur-spoon/  bonus D1 : l'outil Spoon, module Maven autonome (pom, sources, tests, module d'essai)
|-- target/spoon/         (produit, non versionné) les copies transformées des services, leurs rapports et journaux
|-- resources/            (resources.zip) scenarios, controles, sentinelle, agent
|-- examples/             (examples.zip)  micro-exemple Java, deux lecteurs
|-- package.json          raccourcis : npm run parc, locations, frontend, environnement, instrumenter, test:scripts
|-- opentelemetry-javaagent.jar  (téléchargé, non versionné) l'agent Java OpenTelemetry
`-- .gitignore
```

`resources/` et `examples/` viennent des deux autres archives (voir §0) ;
`starter.zip` ne les contient pas.

---

## 12. Bonus : D2, faire travailler le Collector

### Le traitement, et pourquoi il est né en C3

Le traitement est le processeur `transform/confidentialite` de `observabilite/otel-collector-config.yaml`, ajouté à l'étape C3 (§3, « Ce qu'on a choisi de ne pas collecter »).
Il existe parce que certaines requêtes n'atteignent jamais le filtre `FiltreUrlTelemetrie` des services : Tomcat rejette en 400 un chemin avec `%5C` ou un en-tête `Host` mal formé avant tout filtre de Spring, alors que l'agent a déjà ouvert le span SERVER avec ce que l'appelant a écrit.
Le Collector est le seul endroit par où passent tous les spans, de tous les services : on y applique donc une règle unique.
Il retire `user_agent.original`, et remplace par `REDACTED` un `url.path` qui n'a pas la forme d'une route, toute `url.query`, `http.request.method_original`, un `server.address` autre que `localhost`, `127.0.0.1` ou `::1`, et un `client.address` (ou `network.peer.address`) qui n'a pas la forme d'une adresse IP.

D2 n'ajoute pas de second traitement : il montre l'effet de celui-ci sur la même trace, avant et après le Collector, et dit ce qu'il fait gagner et perdre.

### Le mode de comparaison

La configuration de base et `docker-compose.yml` ne changent pas.
Deux fichiers s'y ajoutent :

- `observabilite/otel-collector-comparaison.yaml`, un fragment que le Collector fusionne avec sa configuration (second `--config`). Il ajoute un pipeline `traces/avant` : même récepteur `otlp`, un processeur `filter/comparaison` qui jette tout span dont le TraceId ne commence pas par `d2d2d2d2` (`error_mode: propagate` : sur une erreur d'évaluation, le lot est refusé au lieu de passer), et un exportateur `otlp_http/avant` vers `http://host.docker.internal:4319`, en JSON, sans compression ni nouvelle tentative. Ni `transform`, ni `batch`, ni export vers Jaeger : c'est l'avant brut.
- `observabilite/docker-compose.comparaison.yml`, une surcharge du seul service `collector` (même image, même nom de conteneur, mêmes ports), qui lui donne les deux `--config`, monte le fragment, et déclare `host.docker.internal:host-gateway`.

Le récepteur donne une copie de chaque lot aux deux pipelines.
Comme `transform` modifie les spans, le Collector donne à chaque pipeline sa propre copie : le masquage du pipeline `traces` ne touche pas `traces/avant`, et l'après continue vers Jaeger comme en mode normal.
Seules les traces jouées par le script, reconnues à leur préfixe, sortent du Collector vers l'hôte : les spans bruts des autres requêtes ne quittent jamais le conteneur.
On l'a vérifié en mode de comparaison : cinq `GET /locations` sans `traceparent` puis un avec, et le récepteur n'a reçu qu'un lot, les 4 spans de la seule trace préfixée.

`scripts/comparer-collector.mjs` ouvre un récepteur OTLP/HTTP sur `127.0.0.1:4319`, joue cinq requêtes au service des locations, chacune avec un en-tête `traceparent` dont le TraceId commence par `d2d2d2d2`, puis lit l'avant dans ce qu'il a reçu et l'après dans l'API v3 de Jaeger, par TraceId.
Les valeurs piégées sont factices (`navigateur-factice/1.0`, `client-factice`, `valeur-factice`, `FACTICE`, `hote_factice`, `origine=demo`) : ni le mot de passe ni l'adresse du jeu d'essai ne passent par ce mode, qui recopie volontairement des spans non masqués sur l'hôte.

| Requête | Statut | Attribut visé | Effet attendu |
| ------- | ------ | ------------- | ------------- |
| `GET /locations`, `User-Agent` et `X-Forwarded-For` factices | 200 | `user_agent.original`, `client.address` | retiré, masqué |
| `GET /locations/valeur-factice%5C` | 400 (Tomcat) | `url.path` | masqué |
| méthode `FACTICE` sur `/locations` | 405 | `http.request.method_original` | masqué |
| `GET /locations` avec `Host: hote_factice` | 400 (Tomcat) | `server.address` | masqué |
| `GET /locations?origine=demo` | 200 | `url.query` | identique : déjà `REDACTED` par le filtre du service |

Pour `Host`, on a pris un nom avec un tiret bas : `hote-factice`, bien formé, passe en 200 ; le tiret bas le fait refuser par Tomcat, ce qui reproduit le cas que seul le Collector voit.

La comparaison se fait span par span (même SpanId) : chaque attribut, puis le nom, le genre, le service, la portée, le statut, le parent, les instants de début et de fin et les événements.
On ignore ce qui diffère entre la réception directe et Jaeger sans venir du Collector, et qu'on a constaté en comparant les deux JSON : Jaeger trie les attributs, et il ajoute un attribut `@jaeger@warnings` au span dont le parent (celui de notre `traceparent`) n'est pas dans la trace ; le découpage en lots et le champ `flags` ne sont pas lus.
Les attributs de ressource ne sont pas comparés un à un, puisque le traitement ne touche que les spans ; ils sont dans les deux fichiers JSON conservés, identiques.
Les tailles sont celles du JSON compact de la seule trace, sans les ajouts de Jaeger, mesurées de la même façon des deux côtés.
Elles varient de quelques octets d'une exécution à l'autre (le numéro de processus de la JVM, le nom du fil d'exécution de Tomcat, le port de l'appelant n'ont pas toujours le même nombre de chiffres). Elles changent davantage quand l'agent envoie une trace en deux lots : la ressource est alors écrite deux fois, des deux côtés ; on l'a vu sur des services tout juste démarrés, où la première trace `GET /locations` pesait 6003 octets avant et 5918 après, au lieu de 4783 et 4698. L'écart entre l'avant et l'après d'une même trace, lui, ne dépend que des attributs visés (-85 dans les deux cas).

### Commandes

Depuis la racine, la chaîne lancée et les deux services démarrés avec `--agent` (§6) :

```
# activer le mode de comparaison (seul le Collector est recréé, Jaeger garde ses traces)
docker compose -f observabilite/docker-compose.yml -f observabilite/docker-compose.comparaison.yml up -d --no-deps collector
# comparer
node scripts/comparer-collector.mjs
# revenir au mode normal
docker compose -f observabilite/docker-compose.yml up -d --no-deps collector
# vérifier les preuves
node resources/verifier-confidentialite.mjs --journaux preuves
```

Le port 4319 doit être libre.
Le script rend 0 quand chaque effet attendu est observé, que tous les autres attributs sont identiques, avec autant de spans des deux côtés et aucune fuite ; 1 sinon ; 2 si un service ou Jaeger ne répond pas, si le port 4319 est pris, ou si une trace manque d'un côté (§10).
Les effets attendus se vérifient sur le span d'entrée de chaque trace (le span SERVER ouvert sous notre `traceparent`) : le même attribut changé sur un autre span est un écart, et un span manquant ou des nombres de spans différents s'impriment en lignes `ECHEC`.
En code 0 seulement, il écrit `preuves/collector/comparaison.txt` et, par trace, `<traceId>.avant.json` et `<traceId>.apres.json`, après avoir vérifié qu'aucun ne contient le mot de passe ni l'adresse ; en code 1 ou 2, il n'affiche le résultat qu'à l'écran et garde les preuves précédentes. Il rappelle en fin de course la commande de retour au mode normal.
Sur Docker Desktop (macOS), `host.docker.internal` atteint bien le récepteur ouvert sur `127.0.0.1` : c'est là qu'on l'a essayé.
Sous Linux, `host-gateway` désigne l'adresse du pont Docker et non `127.0.0.1` : il faudrait alors `--ecoute 0.0.0.0`, ce qu'on n'a pas essayé.
Le Collector a sa configuration de base dès qu'on est revenu au mode normal : `comparer-collector.mjs` rend alors 2 (« Rien reçu »), et c'est ce qu'on a vérifié.

### Ce qu'on a observé

On a lancé la comparaison deux fois de suite, code 0 les deux fois. Extrait du `comparaison.txt` de la seconde (chaque exécution tire de nouveaux TraceId et remplace le fichier) :

```
=== en-têtes User-Agent et X-Forwarded-For : GET /locations (User-Agent: navigateur-factice/1.0, X-Forwarded-For: client-factice) ===
statut 200 (attendu 200)   TraceId d2d2d2d27b6263b229d4fedf69ec202f

  span            attribut             avant                           après         effet
  GET /locations  client.address       client-factice                  REDACTED      masqué
  GET /locations  user_agent.original  navigateur-factice/1.0          (absent)      retiré
  27 autre(s) attribut(s) identique(s) des deux côtés
  spans : 4 avant, 4 après   taille JSON : 4783 octets avant, 4698 après (-85)
  OK   user_agent.original retiré
  OK   client.address masqué

=== chemin rejeté par Tomcat (%5C) : GET /locations/valeur-factice%5C ===
statut 400 (attendu 400)   TraceId d2d2d2d282680ad299212c583226f009

  span  attribut  avant                           après         effet
  GET   url.path  /locations/valeur-factice%5C    REDACTED      masqué
  15 autre(s) attribut(s) identique(s) des deux côtés
  spans : 2 avant, 2 après   taille JSON : 3026 octets avant, 3006 après (-20)
  OK   url.path masqué

Total : 13 spans avant, 13 après ; 18039 octets avant, 17931 après.
```

Les trois autres traces donnent `http.request.method_original` de `FACTICE` à `REDACTED` (3158 puis 3159 octets), `server.address` de `hote_factice` à `REDACTED` (2291 puis 2287 octets), et `url.query` à `REDACTED` des deux côtés (4781 octets des deux côtés).

### Ce que le traitement fait gagner

- **La confidentialité là où aucun service ne peut l'assurer** : sur les deux requêtes rejetées par Tomcat, l'avant porte en clair le chemin et l'en-tête `Host` envoyés ; l'après ne les porte plus. C'est la seule défense pour ces cas, et elle vaut pour les trois services, navigateur compris, sans toucher à leur code.
- **Rien d'autre ne bouge** : sur les cinq traces, 13 spans de chaque côté, et en dehors des attributs visés, 97 attributs identiques ; noms, parents, statuts et instants sont les mêmes. Le masquage ne casse ni la structure de la trace ni les durées que lit `diagnostiquer.mjs`.
- **Un peu de volume** : 108 octets de moins sur 18039 (0,6 %), presque tout dû au retrait de `user_agent.original` (85 octets pour une valeur de 22 caractères ; le gain croît avec la longueur de l'en-tête). Remplacer une valeur par `REDACTED` peut aussi coûter un octet (`FACTICE`, 7 caractères). Le gain de volume est marginal : ce n'est pas la raison du traitement.

### Ce qu'il fait perdre

- **Le client** : sans `user_agent.original`, Jaeger ne dit plus si une requête vient du navigateur, de `curl` ou des scénarios Node.
- **L'adresse déclarée par un intermédiaire** : un `X-Forwarded-For` qui n'a pas la forme d'une IP devient `REDACTED` ; il reste `network.peer.address`, lue sur la socket (`127.0.0.1` ici), qui ne dit pas qui est derrière un mandataire.
- **Le détail d'une requête refusée** : pour un chemin non conforme, un `Host` mal formé ou une méthode inventée, on sait qu'il y en a eu un, avec son statut (400, 405), sa route (`/error` pour le 405) et `http.request.method` = `_OTHER`, mais plus ce que l'appelant a écrit. Pour enquêter sur une attaque, il faudrait une autre source, à protéger elle aussi.
- **Un `url.query` utile** : aucune route n'a de paramètre aujourd'hui ; si l'une en avait un jour, il serait masqué aussi, et la règle serait à revoir.

### Ce qu'il coûte

- **L'image** : `transform` n'existe que dans la distribution contrib ; sur ce poste, `otel/opentelemetry-collector-contrib:0.162.0` pèse 482 Mo, contre 151 Mo pour `otel/opentelemetry-collector:0.162.0` (`docker image ls`).
- **Une règle à tenir à jour** : les routes gardées dans `url.path` sont écrites deux fois, dans les filtres des services et dans le Collector ; une nouvelle route oubliée dans le Collector sortirait en `REDACTED`. `observabilite.test.mjs` fixe la liste du Collector, mais aucun test ne la confronte au code des filtres : c'est à la main qu'on les garde égales.
- **Le mode de comparaison lui-même** n'est fait que pour la démonstration : il copie chaque lot dans un second pipeline et évalue le filtre sur chaque span. On ne le laisse pas actif.

La comparaison ne couvre que le service des locations et l'agent Java : le parc et le navigateur passent par le même processeur, mais on ne les a pas comparés ici.

---

## 13. Bonus : D3, concevoir une métrique

### La question

Combien de vélos peut-on retirer à chaque station, en ce moment, et depuis quand une station est-elle vide ?
C'est la question de celui qui rééquilibre le parc : il déplace des vélos d'une station pleine vers une station vide, avant que les abonnés ne se heurtent à un refus.

Ni les journaux ni les traces n'y répondent bien :

- les journaux n'ont que les refus : `parc.mouvement_refuse` avec le motif `aucun_velo` dit qu'une station était vide au moment où quelqu'un a essayé, pas depuis quand, et un retrait réussi n'écrit rien dans le journal du parc ;
- les traces décrivent des requêtes : pour retrouver le stock d'une station, il faudrait rejouer tous les retraits et tous les dépôts depuis le démarrage, et Jaeger perd tout à chaque redémarrage de la chaîne ;
- `GET /stations` donne l'état d'un instant, quand quelqu'un le demande, et n'en garde aucune suite.

Une jauge par station, exportée à intervalle fixe, donne l'état courant et son évolution, sans attendre qu'une requête échoue.

### Les candidates écartées

| Candidate | Pourquoi on ne l'a pas prise |
| --------- | ---------------------------- |
| durée des locations (histogramme) | toutes les locations des scénarios durent moins d'une minute (`duree_minutes=1`) : tout tomberait dans le premier intervalle, et l'histogramme ne dirait rien de plus qu'un compte |
| nombre de refus par motif | déjà dans les journaux : chaque refus écrit un seul `parc.mouvement_refuse` avec son motif, que `controler-journaux.mjs` compte |
| durée du rapport | déjà dans les traces : `parc.consolidation_indice` la porte, `diagnostiquer.mjs` la décompose (§7), et l'agent produit déjà `http.server.request.duration` par route |

### L'instrument

`ServiceParc` crée un `LongUpDownCounter` nommé `parc.velos.disponibles`, d'unité `{velo}`, dans la portée `hai913i.tp3.parc` 1.0.0.
Le `Meter` vient de `ConfigurationTelemetrie`, comme le traceur : sans agent, il n'enregistre rien, et le service se comporte comme avant.

- **valeur de départ** : une fois l'application prête (`ApplicationReadyEvent`, qui arrive après `DonneesInitiales`), `publierDisponibilitesInitiales()` lit en base les vélos retirables de chaque station et les ajoute à la jauge. Un second appel ne fait rien (`AtomicBoolean`).
- **mouvements** : `-1` juste après un retrait réussi, `+1` juste après un dépôt réussi, sur la station lue en base. Aucun refus ne touche la jauge.
- **pourquoi un UpDownCounter** : une jauge observée relirait la base à chaque export, six requêtes SQL toutes les 5 s, chacune avec ses spans dans Jaeger. Ici, la base n'est lue qu'une fois, au démarrage, sous un seul span `parc.disponibilites_initiales` : la lecture de départ forme une trace de 22 spans, au lieu de sept traces séparées.
- **ce qui part** : une somme non monotone, cumulative. Chaque export donne la valeur courante de chaque station.

L'agent du parc exporte en OTLP toutes les 5 s (`INTERVALLE_METRIQUES_MS` dans `scripts/lib.mjs`). Le Collector a un second pipeline, `metrics` : `otlp`, puis `filter/metriques`, puis `batch`, puis `debug/metriques` (verbosity `detailed`), qui écrit chaque point dans `docker logs velos-collector`.
D3 n'ajoute aucun stockage de métriques à la chaîne : Jaeger ne garde que des traces. C'est le bonus D4 (§14) qui en ajoute un, Prometheus.

```
filter/metriques:
  error_mode: propagate
  metrics:
    metric:
      - 'metric.name != "parc.velos.disponibles"'
      - 'resource.attributes["service.name"] != "parc"'
      - 'instrumentation_scope.name != "hai913i.tp3.parc"'
    datapoint:
      - 'Len(datapoint.attributes) != 1'
      - 'not IsMatch(datapoint.attributes["parc.station"], "^(ST-ARCEAUX|ST-COMEDIE|ST-GARE|ST-MOSSON|ST-PEYROU|ST-TRIOLET)$")'
```

Le filtre jette ce qui remplit une condition : toute métrique autre que la jauge, ou qui ne vient pas du service `parc` et de sa portée ; tout point qui n'a pas exactement un attribut ; tout point dont `parc.station` manque ou n'est pas l'un des six codes.
On l'a vérifié en envoyant nous-mêmes au port 4318 trois points forgés de la jauge, que le filtre doit jeter (voir plus bas).
`observer-disponibilites.mjs` applique la même règle en lisant : il ne garde que les points de la ressource `service.name=parc`, de la portée `hai913i.tp3.parc`, avec le seul attribut `parc.station`.

### Cardinalité

| Dimension | Valeurs | D'où elles viennent |
| --------- | ------- | ------------------- |
| `parc.station` | 6 : `ST-ARCEAUX`, `ST-COMEDIE`, `ST-GARE`, `ST-MOSSON`, `ST-PEYROU`, `ST-TRIOLET` | le code de la station trouvée en base, jamais le code reçu ; un refus ne crée aucun point, donc jamais de `inconnue` |

Une métrique, une dimension, six valeurs : **6 séries par instance du parc**.
Le nombre de séries suit le nombre de stations en base, et rien d'autre : ni le trafic, ni ce que tape un utilisateur, ni le nombre de vélos ou de locations.
Ce n'est pas seulement le code du parc qui le garantit : le Collector garde une liste exacte des six codes et un seul attribut par point, ce qui borne la jauge à six séries quoi qu'envoie un service, même un service qui se ferait passer pour le parc avec un autre code ou un attribut en plus.
Si une station était ajoutée au parc, il faudrait ajouter son code à la liste de `filter/metriques` (et au test qui la fixe dans `observabilite.test.mjs`) : sinon ses points seraient jetés, sans erreur, et elle manquerait à la jauge. Une septième station ferait sept séries.
On n'a mis aucune dimension sur le vélo, l'abonné ou la location : chacune ferait croître le nombre de séries avec l'activité, et aucune n'aide à rééquilibrer le parc.
Les attributs de ressource sont ceux des traces (§3, « Ce qui reste collecté ») ; `service.instance.id` change à chaque démarrage du parc, donc un stockage qui garderait l'historique verrait six nouvelles séries par démarrage, et pas davantage.

Ce qu'on a coupé pour ne garder que ces six séries :

- côté agent : les métriques de la JVM (`otel.instrumentation.runtime-telemetry.enabled=false`), les exemplaires (`otel.metrics.exemplar.filter=always_off`), et toute métrique du service des locations (`otel.metrics.exporter=none`) ;
- côté Collector : la liste blanche ci-dessus (nom, service, portée, un seul attribut, six codes).

On a mesuré une fois ce qui arrive sans la liste blanche, avec une configuration temporaire hors du dépôt, sur un parc qui venait de jouer les sept scénarios : **13 métriques et 26 séries par export**. Sept métriques du pool de connexions (`db.client.connections.*`, 8 séries), quatre de l'exportateur et du traitement des spans de l'agent (`otlp.exporter.seen`, `otlp.exporter.exported`, `processedSpans`, `queueSize`, 6 séries), `http.server.request.duration` (6 séries, une par route, méthode et statut, chacune avec ses intervalles d'histogramme, et une de plus à chaque nouveau statut rencontré), et la jauge (6 séries).
Avec la liste blanche, chaque export compte `"metrics": 1, "data points": 6`.

### Commandes

Depuis la racine, la chaîne lancée et les deux services démarrés avec `--agent` (§6) :

```
# les points bruts, dans les journaux du Collector
docker logs velos-collector 2>&1 | grep -A4 "parc.station"
# vider ST-MOSSON puis la remplir, et comparer la jauge à l'API
node scripts/observer-disponibilites.mjs
```

`observer-disponibilites.mjs` lit la jauge dans `docker logs --since <instant> velos-collector` et garde le dernier point de chaque station.
Il joue : l'état de départ ; autant d'ouvertures à `ST-MOSSON` qu'elle a de vélos (lu par `GET /stations` du parc), puis une lecture ; une ouverture de plus, qui doit recevoir 409 ; la restitution de chaque vélo à `ST-MOSSON`, puis une lecture.
Chaque état est tenu 12 s (deux exports et une marge) avant d'être lu. À chaque lecture, il imprime la jauge et `velosDisponibles` station par station, les deux sommes et le nombre de vélos en course.
Il rend 0 si la jauge égale l'API à chaque lecture, avec 0 puis la valeur de départ pour `ST-MOSSON`, et les statuts attendus ; 1 sinon ; 2 si un service ou le Collector ne répond pas, ou si aucun point de la jauge n'est lu (§10).
En code 0 seulement, et après avoir vérifié qu'elle ne contient ni le mot de passe ni l'adresse, il écrit sa sortie dans `preuves/metriques/disponibilites.txt`.

Un point, tel que le Collector l'écrit :

```
Descriptor:
     -> Name: parc.velos.disponibles
     -> Description: Vélos retirables à la station, à cet instant
     -> Unit: {velo}
     -> DataType: Sum
     -> IsMonotonic: false
     -> AggregationTemporality: Cumulative
NumberDataPoints #0
Data point attributes:
     -> parc.station: Str(ST-GARE)
StartTimestamp: 2026-12-04 20:19:32.729256 +0000 UTC
Timestamp: 2026-12-04 20:20:10.487046 +0000 UTC
Value: 0
```

Et la lecture du milieu de `disponibilites.txt` :

```
--- ST-MOSSON vidée (3 location(s) ouverte(s)) ---
  station      jauge   API
  ST-ARCEAUX       5     5   OK
  ST-COMEDIE       6     6   OK
  ST-GARE          0     0   OK
  ST-MOSSON        0     0   OK
  ST-PEYROU        5     5   OK   (hors service)
  ST-TRIOLET       2     2   OK
  somme : jauge 18, API 18 ; vélos en course depuis l'état de départ : 3
  OK    ST-MOSSON vaut 0 (attendu 0)
  OK    une ouverture de plus à ST-MOSSON, refusée par le parc (aucun vélo) : 409 (attendu 409)
```

### Ce qu'on a observé sur les scénarios

Sur une chaîne et des services frais, on a relevé chaque export où la jauge changeait, en jouant `resources/scenarios.mjs`, puis `scripts/scenarios-ajoutes.mjs`, puis deux fois `observer-disponibilites.mjs` (code 0 les deux fois).

| Moment | ARCEAUX | COMEDIE | GARE | MOSSON | PEYROU | TRIOLET | Somme |
| ------ | ------- | ------- | ---- | ------ | ------ | ------- | ----- |
| démarrage | 4 | 7 | 0 | 3 | 5 | 2 | 21 |
| scénario 2, une location ouverte à `ST-COMEDIE` | 4 | 6 | 0 | 3 | 5 | 2 | 20 |
| scénario 7, le vélo rendu à `ST-ARCEAUX` | 5 | 6 | 0 | 3 | 5 | 2 | 21 |
| scénario 8, trois locations en cours pendant les trois rapports | 4 | 5 | 0 | 2 | 5 | 2 | 18 |
| scénario 8, les trois vélos rendus | 5 | 6 | 0 | 3 | 5 | 2 | 21 |
| `observer-disponibilites.mjs`, `ST-MOSSON` vidée | 5 | 6 | 0 | 0 | 5 | 2 | 18 |
| `observer-disponibilites.mjs`, `ST-MOSSON` remplie | 5 | 6 | 0 | 3 | 5 | 2 | 21 |

Ce que la jauge montre :

- **le déséquilibre que les sept scénarios laissent** : un vélo est parti de `ST-COMEDIE` et revenu à `ST-ARCEAUX` ; la somme est la même, la répartition non. Aucune requête ne le demande, et c'est exactement ce qu'il faut savoir pour rééquilibrer.
- **les refus ne bougent rien** : les scénarios 3 (`ST-GARE`, 409) et 4 (`ST-PEYROU`, 503), et la septième ouverture à `ST-MOSSON`, laissent la jauge telle quelle ; leur trace est dans les journaux et dans Jaeger, pas ici.
- **une station vide, et depuis quand** : `ST-GARE` vaut 0 à chaque export depuis le démarrage, `ST-MOSSON` à chaque export pendant que ses trois vélos étaient sortis. La suite des exports dit depuis quand, ce qu'aucun journal ne donne.
- **la jauge et l'API sont d'accord en trafic séquentiel** : à chacune des six lectures des deux exécutions, où les requêtes partent l'une après l'autre, les six stations ont la même valeur des deux côtés. Sous des retraits simultanés, ce n'est plus vrai (limites ci-dessous).

Ses limites, constatées :

- **la station hors service est invisible** : `ST-PEYROU` vaut 5 tout du long, alors que le parc refuse tout retrait (503). La jauge compte les vélos retirables en base, pas ceux qu'un abonné peut prendre ; il faut croiser avec `horsService` de `GET /stations`. Une dimension de plus l'aurait dit, au prix de séries en plus ; l'état hors service ne change jamais ici, on ne l'a pas ajoutée.
- **un creux de moins de 5 s est invisible** : au scénario 9, `ST-TRIOLET` passe de 2 à 1 puis revient à 2 en une quarantaine de millisecondes (ouverture, rendu refusé à `ST-PEYROU`, rendu à `ST-TRIOLET`) : aucun export ne l'a vu. À l'inverse, on a vu `ST-COMEDIE` à 6 et `ST-ARCEAUX` encore à 4 parce qu'un export est tombé entre le scénario 2 et le scénario 7, à moins d'une seconde d'écart : c'est une chance, pas une garantie. La jauge donne un état toutes les 5 s, pas chaque mouvement : pour les mouvements, il y a les traces.
- **des retraits simultanés font dériver la jauge** : on a envoyé six `POST /stations/ST-COMEDIE/retrait` en même temps au parc (7 vélos). Les six ont reçu 200, mais pour trois vélos seulement (`V-0006` quatre fois, `V-0007`, `V-0008`) : la jauge, qui compte un `-1` par retrait réussi, est tombée à 1, alors que `GET /stations` en donne 4. Quatre ouvertures simultanées à `ST-ARCEAUX` (4 vélos) par le service des locations ont donné une réponse 201 et trois 500 ; le parc avait pourtant accepté les quatre retraits, et la jauge est tombée à 0, contre 2 dans l'API. La cause n'est pas la jauge : `ServiceParc.retirer` lit le premier vélo disponible puis l'écrit, sans verrou, et deux requêtes peuvent sortir le même vélo. C'est un défaut du code fourni, qu'on n'a pas corrigé ici (le comportement fonctionnel n'est pas l'objet de D3). L'écart entre la jauge et la base est justement ce qui le révèle : en trafic séquentiel, les deux sont égales ; quand elles divergent, des mouvements ont été comptés deux fois.
- **le filtre borne les séries, pas l'authenticité** : sur cinq points forgés envoyés au port 4318, le Collector a jeté `ST-FAUSSE`, le point avec un attribut `abonne` en plus, celui de `service.name=locations` et celui d'une autre portée ; il a laissé passer le point témoin (`service.name=parc`, portée `hai913i.tp3.parc`, `ST-GARE`, valeur 41). Un émetteur qui imite exactement le parc peut donc fausser une valeur, sans pouvoir ajouter de série : le port 4318 n'a pas d'authentification, comme pour les traces.
- **un retrait avant la publication de départ** : le port du parc s'ouvre un peu avant `ApplicationReadyEvent`. Un retrait dans cet intervalle serait compté deux fois (une fois dans la lecture en base, une fois en `-1`). On ne l'a pas observé : les scénarios commencent après le démarrage.
- **la jauge repart de la base à chaque démarrage** : comme la base est en mémoire et recréée, elle repart du parc de départ, et les deux restent d'accord.

---

## 14. Bonus : D4, exposer les métriques à Prometheus

### Ce qu'on a ajouté

La jauge de D3 ne vivait que dans les journaux du Collector : chaque export y était écrit, puis rien ne le gardait.
D4 la fait garder par un second backend, Prometheus, sans toucher au code des services ni à l'agent.
Trois fichiers changent, tous dans `observabilite/` :

- **`otel-collector-config.yaml`** : un exportateur `prometheus`, ajouté au seul pipeline `metrics`, après la liste blanche de D3 (`exporters: [prometheus, debug/metriques]`), et un processeur `transform/ressource_metriques`, placé entre la liste blanche et `batch` (`processors: [filter/metriques, transform/ressource_metriques, batch]`), qui ne garde dans la ressource que les clés que l'agent du parc émet (voir « Le contrôle des étiquettes »). Le pipeline `traces` ne change pas.

  ```
  prometheus:
    endpoint: 0.0.0.0:8889
    metric_expiration: 1m
  ```

  Il ne pousse rien : il tient une page `/metrics`, au format texte de Prometheus, que Prometheus vient lire. `metric_expiration: 1m` retire une série qui n'a plus reçu de point depuis une minute (parc arrêté, ou redémarré sous une autre instance). On n'a pas mis `resource_to_telemetry_conversion` : les attributs de ressource ne sont pas recopiés sur chaque série, ils restent dans la seule série `target_info`.
- **`docker-compose.yml`** : le Collector déclare `expose: ["8889"]`, sans le publier (ses ports publiés restent 4317 et 4318, et la surcharge du mode de comparaison de D2 ne change pas) ; un troisième service, `prometheus` :

  ```
  prometheus:
    image: prom/prometheus:v3.5.0
    container_name: velos-prometheus
    command:
      - "--config.file=/etc/prometheus/prometheus.yml"
      - "--storage.tsdb.path=/prometheus"
    volumes:
      - ./prometheus.yml:/etc/prometheus/prometheus.yml:ro
    tmpfs:
      - /prometheus:uid=65534,gid=65534,mode=0700
    ports:
      - "127.0.0.1:9095:9090"
    depends_on:
      - collector
  ```

  L'image 3.5.0 est la version à support long de Prometheus 3 ; on l'a tirée et épinglée comme les deux autres. Le stockage est un `tmpfs`, en mémoire comme celui de Jaeger : rien n'est écrit sur le disque de l'hôte, et tout disparaît au `down`. L'image tourne sous `nobody` (65534) : avec un `tmpfs` laissé à `root`, Prometheus s'arrêtait au démarrage (`open /prometheus/queries.active: permission denied`) ; on lui donne donc le `tmpfs`. L'interface n'est publiée que sur `127.0.0.1`, et sur 9095 : un autre Prometheus de la machine peut occuper 9090.
- **`prometheus.yml`**, nouveau : un seul job, `collector`, une seule cible, `collector:8889`, lue toutes les 5 s (le rythme de l'export du parc), avec `honor_labels: true`. Sans cette option, Prometheus remplacerait `job` et `instance` par ceux de la cible (`collector`, `collector:8889`), les mêmes pour tous les services ; avec elle, il garde ceux qu'écrit le Collector : `job="parc"` (le `service.name`) et `instance` (le `service.instance.id`). Le job `collector`, lui, reste celui de la série `up`.

`otelcol-contrib validate` accepte la configuration, seule et avec le fragment de D2, et `promtool check config` accepte `prometheus.yml`.

### Commandes

Depuis la racine, avec la chaîne et les services du §6 :

```
docker compose -f observabilite/docker-compose.yml up -d
# terminal 1
node scripts/demarrer.mjs parc --agent
# terminal 2
node scripts/demarrer.mjs locations --agent
# terminal 3 : vider ST-MOSSON puis la remplir (D3), puis lire Prometheus
node scripts/observer-disponibilites.mjs
node scripts/interroger-prometheus.mjs
```

Puis **http://127.0.0.1:9095**, onglet *Query*, avec par exemple `parc_velos_disponibles` ou `parc_velos_disponibles{parc_station="ST-MOSSON"}` en mode *Graph* ; *Status*, puis *Target health*, montre la cible `collector`.

`interroger-prometheus.mjs` n'utilise que l'API de lecture de Prometheus :

1. la cible : le job `collector` doit être `up` (`/api/v1/targets`) ;
2. le nom de la métrique (`/api/v1/label/__name__/values`) : on a observé `parc_velos_disponibles`, les points du nom OpenTelemetry devenus des tirets bas, sans suffixe (l'unité `{velo}` est une annotation, que l'exportateur n'ajoute pas au nom, et une somme non monotone devient une `gauge`, sans `_total`) ;
3. la valeur courante (`/api/v1/query`), une ligne par station, comparée à `GET /stations` du parc ; un mouvement met jusqu'à deux intervalles à arriver (l'export, puis la lecture), le script relit donc jusqu'à l'accord, pendant 20 s au plus ;
4. la cardinalité, comptée par Prometheus : `count(parc_velos_disponibles)`, `count by (instance)`, et `count by (__name__) ({__name__=~".+"})` pour tout ce qu'il connaît ;
5. la suite de `ST-MOSSON` sur les dix dernières minutes, au pas de 5 s (`/api/v1/query_range`), fenêtre calée sur l'horloge de Prometheus (`time()`), et le creux qu'y a laissé `observer-disponibilites.mjs` ;
6. les étiquettes de toutes les séries `{job="parc"}` (`/api/v1/series`).

Il rend 0 si tout est conforme ; 1 si une valeur diffère de l'API, si la cardinalité n'est pas 6 pour une seule instance, si le creux manque, si un nom ou une étiquette sort de la liste blanche, ou s'il y a une fuite ; 2 si le parc ou Prometheus ne répond pas, si la cible n'est pas `up`, ou si Prometheus n'a aucune série de la jauge (§10).
En code 0 seulement, et après avoir vérifié qu'elles ne contiennent ni le mot de passe ni l'adresse, il écrit sa sortie dans `preuves/metriques/prometheus.txt` et les séries du parc dans `preuves/metriques/prometheus-series.json`.

### La série obtenue

La page que Prometheus lit sur `collector:8889` (on l'a lue depuis le conteneur, avec `wget`), juste après le démarrage du parc :

```
# HELP parc_velos_disponibles Vélos retirables à la station, à cet instant
# TYPE parc_velos_disponibles gauge
parc_velos_disponibles{instance="dc13d41c-f60e-47a8-af9d-f0c9226285c5",job="parc",otel_scope_name="hai913i.tp3.parc",otel_scope_schema_url="",otel_scope_version="1.0.0",parc_station="ST-ARCEAUX"} 4
parc_velos_disponibles{instance="dc13d41c-f60e-47a8-af9d-f0c9226285c5",job="parc",otel_scope_name="hai913i.tp3.parc",otel_scope_schema_url="",otel_scope_version="1.0.0",parc_station="ST-COMEDIE"} 7
...
# HELP target_info Target metadata
# TYPE target_info gauge
target_info{host_arch="aarch64",instance="dc13d41c-f60e-47a8-af9d-f0c9226285c5",job="parc",os_description="Mac OS X 27.2",...,service_version="1.0.0",telemetry_sdk_version="1.66.0"} 1
```

Et l'extrait de `prometheus.txt`, sur une chaîne et des services frais, après les sept scénarios, `requetes-hostiles.mjs`, la comparaison de D2 puis `observer-disponibilites.mjs` :

```
--- parc_velos_disponibles, valeur courante, comparée à GET /stations ---
  station      Prometheus   API   instance
  ST-ARCEAUX            6     6   4aae214e-9f87-402f-9e4d-20b58867f271   OK
  ST-COMEDIE            5     5   4aae214e-9f87-402f-9e4d-20b58867f271   OK
  ST-GARE               0     0   4aae214e-9f87-402f-9e4d-20b58867f271   OK
  ST-MOSSON             3     3   4aae214e-9f87-402f-9e4d-20b58867f271   OK
  ST-PEYROU             5     5   4aae214e-9f87-402f-9e4d-20b58867f271   OK   (hors service)
  ST-TRIOLET            2     2   4aae214e-9f87-402f-9e4d-20b58867f271   OK

--- ST-MOSSON sur 10 min, au pas de 5 s (query_range, de 21:33:47 à 21:43:47 UTC) ---
    3   de 21:41:47 à 21:43:27 UTC   (20 point(s))
    0   de 21:43:32 à 21:43:37 UTC   (2 point(s))
    3   de 21:43:42 à 21:43:47 UTC   (2 point(s))
  OK    creux : 3 -> 0 -> 3, à 0 de 21:43:32 à 21:43:37 UTC (2 point(s))
```

La répartition n'est pas celle du §13 (6 à `ST-ARCEAUX`, 5 à `ST-COMEDIE`) : `verifier-fonctionnel.mjs` et `requetes-hostiles.mjs`, joués avant les scénarios, déplacent eux aussi des vélos ; l'API donne les mêmes valeurs.
Ce que les journaux du Collector ne gardaient pas, la suite le garde : le creux de `ST-MOSSON`, et depuis quand elle est à 0. La suite commence à 21:41:47 et non au démarrage du parc : le Collector venait d'être recréé deux fois (mode de comparaison de D2, puis retour), et sa page était vide le temps du premier export ; Prometheus n'a rien lu pendant ces quelques secondes.
Sur une précédente exécution, le creux a duré trois points (de 21:38:23 à 21:38:33) ; il dépend de l'instant où tombent l'export et la lecture, à 5 s près.

### Cardinalité, mesurée

```
count(parc_velos_disponibles) = 6
count by (instance) (parc_velos_disponibles) :
  4aae214e-9f87-402f-9e4d-20b58867f271  6
count by (__name__) ({__name__=~".+"}) :
  parc_velos_disponibles                 6
  scrape_duration_seconds                1
  scrape_samples_post_metric_relabeling  1
  scrape_samples_scraped                 1
  scrape_series_added                    1
  target_info                            1
  up                                     1
```

Prometheus connaît 12 séries en tout : les 6 de la jauge, une `target_info`, et les 5 qu'il écrit lui-même sur sa cible.
C'est le compte du §13, mesuré cette fois par le backend : 6 séries par instance du parc, et aucune métrique de l'agent, puisque Prometheus ne reçoit que ce qui a passé la liste blanche.
Chaque redémarrage du parc ajoute six séries (une nouvelle `instance`) ; la minute d'expiration passée, les six anciennes ne sont plus lues, mais elles restent dans l'historique de Prometheus jusqu'à ce qu'on le recrée (§10).

### Le contrôle des étiquettes

Les étiquettes permises sont celles qu'on a observées dans `/api/v1/series`, et chacune a sa raison :

| Série | Étiquettes | D'où elles viennent |
| ----- | ---------- | ------------------- |
| `parc_velos_disponibles` | `__name__`, `job`, `instance`, `otel_scope_name`, `otel_scope_version`, `parc_station` | `job` et `instance` : `service.name` et `service.instance.id` ; la portée `hai913i.tp3.parc` 1.0.0 ; `parc_station`, le seul attribut du point. Le Collector écrit aussi `otel_scope_schema_url=""`, et Prometheus ne garde pas une étiquette vide |
| `target_info` | `__name__`, `job`, `instance`, `host_arch`, `os_description`, `os_type`, `os_version`, `process_pid`, `process_runtime_description`, `process_runtime_name`, `process_runtime_version`, `service_version`, `telemetry_distro_name`, `telemetry_distro_version`, `telemetry_sdk_language`, `telemetry_sdk_name`, `telemetry_sdk_version` | la ressource du parc, celle de ses traces (§3, « Ce qui reste collecté ») |

`interroger-prometheus.mjs` vérifie que chaque série `{job="parc"}` est l'une des deux, que chacune de ses étiquettes est dans la liste de sa série, que `parc_station` est l'un des six codes, que `target_info` ne porte ni `process_command_line`, ni `process_command_args`, ni `process_executable_path`, ni `host_name` (que `otel.resource.disabled.keys` retire, §3), et que nulle part, dans les 1780 caractères des séries, n'apparaît le mot de passe, un de ses fragments, `motDePasse` ou l'adresse.
Il vérifie aussi qu'aucune autre métrique n'existe que la jauge, `target_info` et celles de Prometheus sur sa cible.
Une étiquette nouvelle (un attribut ajouté au point, ou `resource_to_telemetry_conversion` activé, qui recopierait la ressource sur chaque série) le fait rendre 1 : la liste blanche est à revoir avant de l'accepter.

Le port 4318 n'est pas authentifié : un émetteur qui imite exactement le parc (`service.name=parc`, portée `hai913i.tp3.parc`, nom de la jauge, station valide) passe `filter/metriques`.
Sans autre règle, tout ce qu'il mettait dans sa ressource devenait une étiquette de `target_info` dans Prometheus.
Le processeur `transform/ressource_metriques` ferme ce chemin : en contexte `resource`, `keep_keys(resource.attributes, [...])` ne garde que les seize clés relevées dans `target_info` (`service.name`, `service.instance.id`, `service.version`, `host.arch`, les trois `os.*`, `process.pid`, les trois `process.runtime.*` et les cinq `telemetry.*`), et retire tout le reste avant l'export, vers Prometheus comme vers `debug/metriques`.
On l'a rejoué sur une chaîne recréée : un point forgé envoyé au port 4318, avec `host.name`, `user_password` et un autre `service.instance.id`, a donné une `target_info` sans aucune étiquette en plus de `job` et `instance`, et ni `host.name` ni `user_password` n'apparaissaient dans les journaux du Collector ; `interroger-prometheus.mjs` a ensuite rendu 0.
Un tel émetteur peut donc fausser une valeur (le point forgé valait 41 à `ST-GARE`), mais il ne peut ajouter ni étiquette, ni station hors des six codes. Il peut en revanche ouvrir une `instance` de plus, en inventant un `service.instance.id` : on l'a vu, une série de plus sous `instance="forge-0000-0000"`, au plus six par instance inventée, qui disparaissent une minute après son dernier point (`metric_expiration`). C'est ce que `interroger-prometheus.mjs` signale en comptant les instances.

### Pourquoi un second backend, à côté de Jaeger

- **Deux modèles de données.** Jaeger range des événements : un span par opération, avec ses attributs, regroupés en traces ; il répond à « que s'est-il passé pendant cette requête ? ». Prometheus range des séries temporelles : une valeur par série et par instant, sans requête derrière ; il répond à « combien, en ce moment, et comment cela a évolué ? ». La jauge n'a pas sa place dans Jaeger, qui ne reçoit d'ailleurs aucune métrique ; dans les journaux du Collector, elle n'était qu'un défilement sans historique ni requête possible.
- **Un langage de requête fait pour les séries.** PromQL calcule sur la durée : `min_over_time(parc_velos_disponibles[10m])` dit si une station a été vide dans les dix dernières minutes, `sum(parc_velos_disponibles)` donne le parc entier, `deriv` ou `delta` le sens dans lequel une station se vide. Pour une métrique cumulative, comme les durées HTTP qu'on jette aujourd'hui, `rate` et `histogram_quantile` donneraient un débit et des quantiles. Rien de cela n'existe dans Jaeger.
- **Des alertes.** Une règle `parc_velos_disponibles == 0` tenue `for: 10m` préviendrait celui qui rééquilibre, ce qui était la question du §13. On n'en a pas écrit (ni Alertmanager, ni règle) : c'est le pas suivant, pas l'objet de D4.
- **Le Collector répartit vers des backends spécialisés.** Les services n'ont pas changé : le parc exporte toujours en OTLP sur 4317, et ne sait pas que Prometheus existe. Seul le Collector a reçu un exportateur de plus, dans le seul pipeline `metrics`. Changer demain de backend de métriques ne toucherait que `observabilite/`, comme le dit l'en-tête de `otel-collector-config.yaml`. Et la liste blanche, placée avant l'exportateur, vaut pour tous les backends : Prometheus ne peut pas recevoir une série que les journaux du Collector n'auraient pas montrée.

### La topologie montée en B1, avant et après

Avant (B1 à D3), tout est poussé (*push*) vers le Collector, qui pousse vers Jaeger :

```
parc (agent)       --OTLP/gRPC :4317--\
locations (agent)  --OTLP/gRPC :4317---+--> Collector --OTLP jaeger:4317--> Jaeger    (hôte :16686)
navigateur         --OTLP/HTTP :4318--/        |
                                               `--> debug/metriques (docker logs velos-collector)
```

Après (D4), un troisième conteneur lit (*pull*) le Collector :

```
parc (agent)       --OTLP/gRPC :4317--\
locations (agent)  --OTLP/gRPC :4317---+--> Collector --OTLP jaeger:4317--> Jaeger      (hôte :16686)
navigateur         --OTLP/HTTP :4318--/      |   |
                                             |   `--> debug/metriques (docker logs velos-collector)
                                             |
                                             +-- page /metrics, collector:8889 (réseau interne)
                                                   ^
                                                   |  lue toutes les 5 s (pull)
                                                 Prometheus                 (hôte 127.0.0.1:9095)
```

### Ce que cela change

- **Le Collector est aussi lu, et plus seulement écrit.** Jusqu'ici, il recevait et poussait ; il sert maintenant une page que Prometheus vient chercher. Le sens du flux s'inverse sur ce seul lien : c'est Prometheus qui décide du rythme (5 s), et une valeur lue peut avoir jusqu'à deux intervalles de retard sur le parc (l'export, puis la lecture).
- **Un conteneur et un port de plus.** `velos-prometheus` (l'image pèse 423 Mo sur ce poste, `docker image ls`), et le port 9095 de l'hôte, sur la boucle locale seulement. Le port 8889 n'est pas publié : seul Prometheus l'atteint, par le nom `collector` du réseau du projet. Il faut maintenant libérer 9095 en plus (§8) ; 9090 n'est jamais pris.
- **Une panne du Collector devient visible.** Jusqu'ici, un Collector arrêté ne se voyait que par l'absence de traces. Prometheus écrit à chaque lecture une série `up` : on a arrêté `velos-collector` (`docker stop`), et en 12 s `up{job="collector"}` valait 0, la cible était `down` (« no such host »), et la jauge n'avait plus de série ; relancé, `up` est revenu à 1 et `count` à 6 en 15 s. Une panne du parc, elle, ne se voit qu'après la minute d'expiration (§10), puisque `up` mesure le Collector.
- **Un historique, mais en mémoire.** Prometheus garde les séries tant que son conteneur vit ; un `down` les efface, comme les traces de Jaeger. Pour un historique durable, il faudrait un volume, ce qu'on n'a pas voulu ici.
- **Les autres modes ne bougent pas.** Le mode de comparaison de D2 ne recrée que le Collector, avec les mêmes nom et ports : `comparer-collector.mjs` a rendu 0, et Prometheus a continué de lire la cible (`up` à 1) pendant la comparaison comme après le retour au mode normal.

### Ce qu'on a vérifié

Sur une chaîne recréée et des services frais, dans cet ordre : `verifier-fonctionnel.mjs` (21 contrôles), `requetes-hostiles.mjs` (22 requêtes), la sentinelle sur `journaux` et Jaeger (4 sources, à 0), puis les sept scénarios, les contrôles B1 et B2 de `controler-traces.mjs` (le B3 demande un geste du navigateur), la comparaison de D2 (code 0, puis retour au mode normal), `observer-disponibilites.mjs` (code 0), `interroger-prometheus.mjs` (code 0) et la sentinelle sur `preuves` (`OK : 29 source(s) inspectée(s).`).
`interroger-prometheus.mjs` a aussi rendu 0 deux fois de suite sur une exécution précédente.

---

## 15. Bonus : D1, instrumenter par transformation de source, avec Spoon

### La règle R-D1

> Toute méthode publique, d'instance, non abstraite, écrite dans le source, d'une classe annotée `@Service` ou `@Component` d'un paquet dont le nom finit par `.service`, reçoit `@WithSpan("<préfixe>.<nom_de_la_méthode_en_snake_case>")`, sans aucun `@SpanAttribute`.
> Préfixes : `ServiceLocations` → `location`, `Abonnes` → `abonne`, `ServiceParc` → `parc` ; une autre classe candidate arrête l'outil.

Une méthode qui remplit ces conditions est quand même écartée, avec un code, dans quatre cas :

| Code | La méthode... |
| ---- | ------------- |
| `DEJA_WITHSPAN` | porte déjà `@WithSpan` |
| `SPAN_EXPLICITE` | ouvre un span explicite (`spanBuilder`) |
| `SPAN_COURANT` | lit `Span.current()`, directement ou par une méthode de sa classe (calculé par point fixe) |
| `FAUTE_RECOPIE_PARAMETRE` | construit une exception dont un argument lit un de ses paramètres, y compris dans un lambda, ou passe un de ses paramètres à une méthode de sa classe déjà écartée pour ce motif (point fixe) |

Les méthodes qui ne remplissent pas les conditions sont listées aussi, avec `HORS_COMPOSANT`, `NON_PUBLIQUE`, `STATIQUE` ou `ABSTRAITE` : le rapport a une ligne par méthode écrite de la couche service, et aucune n'est passée sous silence.

### Pourquoi ces points

- **La couche service, et elle seule.** C'est là que sont les opérations du métier (§2), et c'est la seule couche que l'agent ne voit pas : le contrôleur est déjà le span SERVER de la requête, et les dépôts sont déjà couverts par Spring Data, Hibernate et JDBC. Un span de plus sur un contrôleur ou un dépôt doublerait un span existant, ce que le §3 range dans le bruit.
- **Publique, d'instance, dans un composant.** C'est le contrat de la couche, ce que le contrôleur appelle. Une méthode privée ou statique est une étape interne (`refus`, `motifDe`, `attendre`, `domaineDe`) : un span par étape interne serait du bruit, et l'agent les instrumenterait aussi bien, puisqu'il réécrit le bytecode de la méthode annotée, quelle qu'elle soit.
- **Le nom.** `<préfixe>.<méthode>` a la forme de nos noms écrits à la main (`abonne.verification`, `parc.consolidation_indice`) et de ce que le contrôle 5 de `controler-traces.mjs` exige (`NOM_METIER`) : l'outil refuse de produire un nom qui ne le satisferait pas.
- **Aucun `@SpanAttribute`.** Les paramètres de la couche service sont des saisies : un code de station tapé par l'utilisateur, une référence, l'adresse et le mot de passe de `Abonnes.verifier`. Une règle ne sait pas lequel est sûr ; elle n'en publie donc aucun (§3, minimisation).
- **`DEJA_WITHSPAN` et `SPAN_EXPLICITE`.** Une seconde passe ne doit rien changer, et une méthode qui a déjà son span (`ouvrir`, `restituer`, `indiceRotation`, `publierDisponibilitesInitiales`) en aurait deux, l'un autour de l'autre, et l'annotation enregistrerait en plus l'exception que le span explicite s'interdit d'enregistrer.
- **`SPAN_COURANT`.** `ServiceParc.refus` ajoute l'événement `parc.mouvement_refuse` sur `Span.current()`, qui est aujourd'hui le span SERVER du retrait. Sous `@WithSpan`, le span courant de `retirer` et de `deposer` deviendrait le nouveau span : l'événement changerait de span, le contrôle 6 de `controler-traces.mjs` échouerait, et la ligne de journal `parc.mouvement_refuse` porterait un autre `span_id` que celui que vérifie `controler-correlation.mjs`.
- **`FAUTE_RECOPIE_PARAMETRE`.** Sur une méthode annotée qui lève une exception, l'agent enregistre l'exception sur le span, message compris. Or `StationIntrouvable`, `LocationIntrouvable` et `MouvementImpossible` recopient le code ou la référence reçus. `requetes-hostiles.mjs` envoie au parc `GET /stations/<adresse>` : `ServiceParc.station(code)` lève alors une faute dont le message contient l'adresse, et ce message finirait dans Jaeger. C'est ce que le §3 interdit (« on n'appelle jamais `recordException` ») ; seule `abonne.verification` porte une exception, au message fixe. On l'a déduit du code ; on n'a pas joué la règle naïve sur les services.

### L'outil : le modèle, pas le texte

`outils/instrumenteur-spoon/` est un module Maven autonome (Java 17, Spoon 11.5.0, sans parent Spring) : aucun service n'en dépend, et il ne fait partie d'aucun jar livré.

- `Instrumenteur` construit le modèle Spoon de `src/main/java` du service (niveau Java 17, commentaires gardés, classpath du service calculé par `mvn dependency:build-classpath` pour résoudre `Span`, `Tracer` et les annotations de Spring).
- `RegleInstrumentation` décide, en lisant le modèle : modificateurs, noms complets des annotations, appels (`spanBuilder` ; `current` dont le type déclarant est `io.opentelemetry.api.trace.Span`), constructions d'objets dont le type est un sous-type de `Throwable`, et lectures de variables dont la déclaration est un paramètre de la méthode (et non d'un lambda). Les deux motifs transitifs sont des points fixes sur les appels et les références de méthode internes à la classe.
- `ProcesseurWithSpan` (un `AbstractProcessor<CtMethod<?>>`) pose l'annotation avec `Factory.Annotation().annotate(methode, WithSpan.class, "value", nom)` et ajoute un `CtImport` à l'unité de compilation, une seule fois. Aucun `createCodeSnippet`, aucune expression régulière sur le source.
- `Instrumenteur.imprimer` écrit chaque unité modifiée **en entier depuis le modèle**, avec l'imprimante standard de Spoon (`DefaultJavaPrettyPrinter`, imports automatiques, commentaires du modèle). Rien n'est inséré dans le texte d'origine. On avait d'abord pris le `SniperJavaPrettyPrinter`, qui ne réimprime que ce qui a changé ; dans sa version 11.5.0, il est inutilisable sur ce code : sur `ServiceLocations`, il s'arrête sur le record privé `Motif` (`CtRecordImpl does not have CtRole.TYPE`), et sur `ServiceParc` il colle l'annotation au mot-clé (`@WithSpan("parc.stations")public List<Station> stations()`) ; devant une Javadoc, il la place avant le commentaire. Le prix de l'imprimante standard : elle réimprime toute l'unité à sa façon (imports regroupés et triés, lignes vides, Javadoc d'une ligne étalée sur trois, expressions longues sur une seule ligne), si bien que le diff texte n'est plus lisible comme preuve.
- `VerificationModele` (`--verifier`) remplace donc le diff texte comme preuve. Il relit avec Spoon l'original et la copie, rejoue la règle sur l'original pour savoir quelles méthodes devaient être annotées et sous quel nom, vérifie dans le modèle de la copie que chacune porte ce `@WithSpan`, retire ces annotations (et l'import de `WithSpan` s'il ne sert plus), puis imprime chaque unité des deux côtés avec la même imprimante : les textes doivent être identiques. Les fichiers que la règle ne touche pas doivent l'être octet pour octet. Une constante changée, un nom de span faux, une annotation de plus ou un fichier non réécrit modifié le font échouer (tests JUnit).
- La sortie est une copie octet pour octet du module (sans son `target/`), où seules les unités modifiées sont réécrites (une par service ici : `ServiceParc.java`, `ServiceLocations.java`). L'outil refuse une sortie située dans `parc/`, dans `locations/` ou dans le module lu, et une sortie non vide. Il écrit un rapport `.txt` et `.json` trié, sans date, sans chemin absolu et sans nom de paramètre (les signatures ne portent que des types).
- Avec `--sans-garde`, il applique la règle naïve, sans `SPAN_COURANT` ni `FAUTE_RECOPIE_PARAMETRE`, et n'écrit que son rapport.

### Commandes

Depuis la racine, après la construction du §5 :

```
node scripts/instrumenter-spoon.mjs tous     # ou parc, ou locations ; npm run instrumenter -- tous
docker compose -f observabilite/docker-compose.yml up -d
node scripts/comparer-spoon.mjs              # ports 8080 et 8081 libres : il démarre lui-même les services
```

`instrumenter-spoon.mjs` vérifie que `git status --porcelain parc locations` est vide avant et après, construit l'outil avec ses 24 tests, puis, pour chaque service : calcule son classpath, vide `target/spoon/<service>/`, y écrit la copie transformée, applique la règle naïve, construit la copie (`mvn clean package`, tests compris), garde le diff texte (`git diff --no-index -U0`, informatif) et lance la vérification par le modèle. Il rend 0 si chaque copie se construit avec 44 et 76 tests réussis et si la vérification rend 0 avec les mêmes noms de span que le rapport ; 1 sinon, ou si une preuve contiendrait le mot de passe ou l'adresse ; 2 si les sources d'origine sont modifiées ou si l'outil ne se construit pas. En code 0, il écrit `preuves/spoon/<service>.diff`, `<service>-regle.txt` et `.json`, `<service>-naif.txt` et `<service>-verification.txt`. Il dure environ 80 s ici.

`comparer-spoon.mjs` démarre les jars d'origine avec l'agent (les options de `demarrer.mjs --agent`, journaux dans `target/spoon/journaux/`), joue neuf requêtes, chacune avec un `traceparent` dont le TraceId commence par `d1d1d1d1`, attend que Jaeger ait toutes les traces, arrête les services, puis recommence avec les jars transformés. Les valeurs sont factices : l'ouverture est faite avec un abonné inventé (401), le rapport, la restitution et la lecture visent `L-9999` (404), et le parc reçoit un retrait et une lecture à `ST-AILLEURS` (404). Il rend 0 si chaque requête a le même statut des deux côtés, si aucun span ne disparaît, si les spans ajoutés sont exactement ceux attendus, sans événement `exception`, et si `parc.mouvement_refuse` reste sur le span SERVER du retrait ; il écrit alors `preuves/spoon/comparaison.txt`. Il arrête tout ce qu'il a démarré, y compris en cas d'erreur.

### Ce que l'outil a décidé

Extrait de `preuves/spoon/parc-regle.txt` :

```
ECARTEE  ServiceParc          attendre(int)                     NON_PUBLIQUE
ECARTEE  ServiceParc          deposer(String, String)           SPAN_COURANT (via refus(String, String, String, E))
ANNOTEE  ServiceParc          disponibles(String)               @WithSpan("parc.disponibles")
ECARTEE  ServiceParc          indiceRotation(String)            SPAN_EXPLICITE
ECARTEE  ServiceParc          publierDisponibilitesInitiales()  SPAN_EXPLICITE
ECARTEE  ServiceParc          refus(String, String, String, E)  NON_PUBLIQUE
ECARTEE  ServiceParc          retirer(String)                   SPAN_COURANT (via refus(String, String, String, E))
ECARTEE  ServiceParc          station(String)                   FAUTE_RECOPIE_PARAMETRE (construit StationIntrouvable avec un paramètre)
ANNOTEE  ServiceParc          stations()                        @WithSpan("parc.stations")
ECARTEE  StationIndisponible  code()                            HORS_COMPOSANT
ECARTEE  StationIntrouvable   code()                            HORS_COMPOSANT

Totaux : 11 méthode(s) examinée(s), 2 annotée(s), 9 écartée(s)
```

Et de `preuves/spoon/locations-regle.txt` :

```
ECARTEE  Abonnes           domaineDe(String)                                      STATIQUE
ECARTEE  Abonnes           empreinte(String)                                      NON_PUBLIQUE
ECARTEE  Abonnes           verifier(String, String)                               DEJA_WITHSPAN
ECARTEE  ServiceLocations  echec(Span, String, String, String, RuntimeException)  NON_PUBLIQUE
ECARTEE  ServiceLocations  location(String)                                       FAUTE_RECOPIE_PARAMETRE (construit LocationIntrouvable avec un paramètre)
ANNOTEE  ServiceLocations  locations()                                            @WithSpan("location.locations")
ECARTEE  ServiceLocations  motifDe(RuntimeException)                              NON_PUBLIQUE
ECARTEE  ServiceLocations  ouvrir(String, String, String)                         SPAN_EXPLICITE
ECARTEE  ServiceLocations  rapport(String)                                        FAUTE_RECOPIE_PARAMETRE (via location(String))
ECARTEE  ServiceLocations  restituer(String, String)                              SPAN_EXPLICITE
ANNOTEE  ServiceLocations  stations()                                             @WithSpan("location.stations")

Totaux : 11 méthode(s) examinée(s), 2 annotée(s), 9 écartée(s)
```

`station(String)` est écartée par le lambda de `orElseThrow(() -> new StationIntrouvable(code))` ; `rapport(String)` par transitivité, parce qu'elle passe sa référence à `location(String)`. `retirer` et `deposer` construisent aussi des fautes qui recopient le code, mais ne portent que le premier motif dans l'ordre des codes.

La preuve par le modèle (`preuves/spoon/parc-verification.txt`) :

```
ANNOTEE ServiceParc#disponibles(String) @WithSpan("parc.disponibles"), retirée du modèle de la copie
ANNOTEE ServiceParc#stations() @WithSpan("parc.stations"), retirée du modèle de la copie
modèle  24 unité(s) imprimée(s) des deux côtés, 24 identique(s) après retrait des annotations de la règle
octets  31 fichier(s) identique(s) octet pour octet ; réécrit(s) : src/main/java/hai913i/tp3/parc/service/ServiceParc.java
OK : la copie ne diffère de l'original que par les annotations de la règle.
```

Pour les locations : 36 unités identiques, 49 fichiers identiques octet pour octet, seul `ServiceLocations.java` réécrit. Le diff texte (`preuves/spoon/parc.diff`) compte 61 lignes ajoutées et 69 retirées pour le parc (54 et 57 pour les locations), dont les deux annotations ; le reste est la mise en forme de l'imprimante, par exemple :

```
@@ -61,2 +59,3 @@ public class ServiceParc {
-    private static final AttributeKey<Long> VELOS_CONSOLIDES =
-            AttributeKey.longKey("parc.velos_consolides");
+
+    private static final AttributeKey<Long> VELOS_CONSOLIDES = AttributeKey.longKey("parc.velos_consolides");
+
```

### Le projet transformé se construit et ses tests passent

```
=== parc ===
  Tests run: 44, Failures: 0, Errors: 0, Skipped: 0   BUILD SUCCESS
  OK : la copie ne diffère de l'original que par les annotations de la règle.
=== locations ===
  Tests run: 76, Failures: 0, Errors: 0, Skipped: 0   BUILD SUCCESS
  OK : la copie ne diffère de l'original que par les annotations de la règle.
```

Ce sont les 44 et 76 tests des services, joués sur les copies réimprimées, record privé `Motif` compris. Ils passent sans changement parce que, sans agent, `@WithSpan` n'a aucun effet : il ne fait que marquer la méthode. C'est aussi leur limite : ils prouvent que la transformation ne casse ni la compilation ni le comportement, pas que les spans sont bons ; c'est le rôle du rejeu. Deux exécutions de suite donnent des preuves identiques (`diff -r` vide), et `git status` reste vide sur `parc/` et `locations/`.

Les 24 tests de l'outil couvrent, sur le module d'essai, chaque motif d'exclusion, le lambda, le paramètre d'un lambda (qui ne compte pas), un appel avec une constante (qui ne compte pas), la transitivité sur deux niveaux, `Span.current()` direct, par une méthode et par une référence de méthode, le paramètre `motDePasse` resté sans `@SpanAttribute`, l'import unique, une seconde passe identique au caractère près, les fichiers non modifiés recopiés octet pour octet, les commentaires gardés, le rapport sans nom de paramètre, la vérification par le modèle (acceptée sur la copie, refusée sur une copie non transformée et sur quatre modifications en plus de l'annotation), et le refus des sorties dans un service. On a vérifié qu'ils mordent : compter le paramètre d'un lambda, couper le point fixe après un tour, retirer `SPAN_COURANT` (trois tests en échec chaque fois), ou ne plus comparer les unités imprimées dans la vérification (un test en échec).

### Comparaison avec l'instrumentation écrite à la main

**Ce que la règle attrape qu'on avait oublié.** À la main, on avait posé des spans là où une question les demandait (Q1 à Q3) : l'ouverture, la restitution, la consolidation, la vérification de l'abonné. Les lectures, elles, n'avaient aucun span du métier. La règle en pose quatre : `location.stations` (le relais vers le parc de `GET /stations`), `location.locations`, `parc.stations` et `parc.disponibles`. Le dernier révèle une lecture en 1 + N : `ParcController.lister` appelle `stations()` une fois, puis `disponibles(code)` une fois par station, soit six requêtes SQL de plus pour une liste de six stations, et autant de spans `parc.disponibles`. L'agent montrait déjà ces requêtes SQL, mais à plat sous le span SERVER ; avec la règle, chacune est rangée sous l'appel du métier qui l'a faite.

**Ce qu'elle produit qu'on n'aurait pas écrit.** Ces six spans par liste, et un de plus après chaque retrait ou dépôt réussi (`ParcController` relit `disponibles(code)` pour sa réponse), que personne ne demande : c'est le coût en bruit d'une règle mécanique. Chaque span ajouté porte aussi les quatre attributs que l'agent pose sur un `@WithSpan` : `code.namespace` (la classe), `code.function` (la méthode), `thread.id` et `thread.name`, qu'on n'avait mis sur aucun span manuel.

Le rejeu (`preuves/spoon/comparaison.txt`, code 0, chaîne recréée, les deux versions démarrées par le script) :

| Requête | Statut | Spans avant | Spans après | Spans ajoutés | Durée de la requête, avant puis après |
| ------- | ------ | ----------- | ----------- | ------------- | ------------------------------------- |
| locations `GET /stations` | 200 | 24 | 32 | `location.stations` x1, `parc.stations` x1, `parc.disponibles` x6 | 11,2 ms, 16,4 ms |
| parc `GET /stations` | 200 | 22 | 29 | `parc.stations` x1, `parc.disponibles` x6 | 6,9 ms, 7,5 ms |
| locations `GET /locations` | 200 | 4 | 5 | `location.locations` x1 | 446,2 ms, 459,7 ms |
| ouverture, abonné factice | 401 | 3 | 3 | aucun | 86,1 ms, 84,6 ms |
| rapport de `L-9999` | 404 | 5 | 5 | aucun | 29,6 ms, 31,6 ms |
| restitution de `L-9999` | 404 | 6 | 6 | aucun | 5,3 ms, 5,6 ms |
| lecture de `L-9999` | 404 | 5 | 5 | aucun | 2,1 ms, 2,2 ms |
| parc, retrait à `ST-AILLEURS` | 404 | 5 | 5 | aucun ; `parc.mouvement_refuse` reste sur le SERVER | 44 ms, 57,1 ms |
| parc, lecture de `ST-AILLEURS` | 404 | 5 | 5 | aucun | 2,9 ms, 3,4 ms |

En tout, 79 spans avant et 95 après (+16), tous sur les trois lectures. Les six `parc.disponibles` d'une liste du parc durent 4 ms en tout (0,7 ms chacun) ; vus depuis les locations, 6,5 ms (1,1 ms chacun). Aucun span ajouté ne porte d'événement `exception`, et les six requêtes en erreur n'en gagnent aucun : c'est l'effet attendu des deux gardes. Les durées sont celles d'une seule exécution, sur des services démarrés juste avant : `GET /locations` est la première lecture de la base des locations, d'où ses 450 ms des deux côtés ; les écarts entre avant et après restent de l'ordre de la variation d'une requête à l'autre, et on n'en tire aucune mesure du coût de l'agent.

### La règle naïve, chiffrée

Sans `SPAN_COURANT` ni `FAUTE_RECOPIE_PARAMETRE` (`preuves/spoon/<service>-naif.txt`), la règle annote 5 méthodes du parc au lieu de 2, et 4 des locations au lieu de 2 :

| Méthode annotée en plus | Ce que cela casserait |
| ----------------------- | --------------------- |
| `ServiceParc.retirer`, `ServiceParc.deposer` | l'événement `parc.mouvement_refuse` quitte le span SERVER (contrôle 6 de B2, corrélation de B4), et l'exception, au message qui contient le code ou l'identifiant du vélo, est enregistrée |
| `ServiceParc.station` | `GET /stations/<saisie>` : le message de `StationIntrouvable`, avec la saisie, part dans Jaeger (la requête hostile à l'adresse de §3) |
| `ServiceLocations.location`, `ServiceLocations.rapport` | `GET /locations/<référence>` et son rapport : le message de `LocationIntrouvable`, avec la référence saisie, part dans Jaeger |

Les deux clauses évitent donc 5 annotations sur 9 : plus de la moitié de ce qu'une règle naïve poserait serait une régression de confidentialité ou de structure.

### Coûts

- Un module de plus à construire (Spoon et ses dépendances : un jar de 15 Mo) et environ 80 s pour transformer, construire, tester et vérifier les deux copies.
- Une règle à tenir à jour : la table des préfixes (une nouvelle classe de service arrête l'outil tant qu'on ne l'y ajoute pas) et les clauses d'exclusion, qui encodent des connaissances sur nos propres conventions (`refus`, messages des fautes).
- Le code qui tourne n'est plus celui qu'on lit : les spans ajoutés n'apparaissent que dans la copie. Ici la copie n'est qu'une démonstration ; les services démarrés par `demarrer.mjs` restent ceux d'origine.
- Des spans de plus à chaque requête, à exporter et à stocker.

### Limites

- La règle est syntaxique et ne regarde qu'une classe : un `Span.current()` atteint par une autre classe, ou une faute construite par une fabrique d'une autre classe, lui échappe. Elle ne voit pas non plus les données : elle écarte `station(String)` parce qu'un paramètre entre dans une exception, sans savoir si c'est une saisie.
- Un message de faute fixe, comme celui d'`AbonneRefuse`, laisserait annoter la méthode : c'est voulu (`messageFixe` dans le module d'essai), mais l'agent enregistrerait alors la pile de l'exception.
- Seules les méthodes sont visées, pas les constructeurs ; seul `src/main/java` est lu ; les méthodes implicites (accesseurs d'un record) ne sont pas listées.
- `@WithSpan` ne fait rien sans l'agent : la transformation dépend du mode de démarrage.
- La copie est réimprimée à la façon de Spoon : relue par un humain, elle diffère de l'original sur toute la mise en forme de l'unité touchée. La vérification ne porte que sur ce que le modèle de Spoon contient : un détail de mise en forme ou un commentaire que Spoon ne rattache à aucun élément ne serait pas comparé.
