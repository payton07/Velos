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

## 3. Ce qui manque (volontairement)

L'application **n'émet aucune télémétrie applicative** :

- pas une seule ligne de journalisation, dans aucune des deux applications
  dorsales ni dans le frontal ;
- aucun span écrit à la main, aucune annotation d'instrumentation ;
- aucune dépendance OpenTelemetry dans les `pom.xml` ni dans le
  `package.json` ;
- aucun Collector, aucun Jaeger, aucun `docker-compose.yml`.

Lancez les services et exercez-les ; vous verrez que la sortie reste vide.
C'est le point de départ du TP.

**Décider où observer, quoi émettre et comment, c'est le travail demandé.**
Le sujet dit ce qui est attendu.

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
| OpenTelemetry Collector  | **0.162.0** (image Docker épinglée)         |
| Jaeger                   | **2.22.0** (image Docker épinglée)          |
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

Le Collector et Jaeger tournent dans Docker ; l'agent OpenTelemetry s'attache aux deux JVM avec `--agent`, et le navigateur exporte ses propres traces.
L'ordre reste le même : la chaîne, puis le parc, puis les locations, puis l'interface web.

```
docker compose -f observabilite/docker-compose.yml up -d
node resources/telecharger-agent.mjs          (une seule fois)
rm -rf journaux                               (vider les journaux d'une exécution précédente)
node scripts/demarrer.mjs parc --agent        (terminal 1)
node scripts/demarrer.mjs locations --agent   (terminal 2)
node resources/scenarios.mjs
cd frontend && npm start                      (terminal 3)
```

Puis, dans **http://localhost:4200**, cliquer « Louer » sur une station, puis « Rendre » sur la location ouverte, et enfin :

```
node scripts/controler-traces.mjs
node scripts/controler-correlation.mjs
```

Le Collector écoute sur **4317** (OTLP/gRPC, les deux JVM) et sur **4318** (OTLP/HTTP, le navigateur, avec un CORS limité à `http://localhost:4200`).
Les traces sont visibles sur **http://localhost:16686**, sous trois services : `parc`, `locations` et `velos-frontend`.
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
node resources/scenarios.mjs              les sept scenarios, et leurs durées
node resources/verifier-fonctionnel.mjs   21 contrôles du socle fonctionnel
node resources/verifier-confidentialite.mjs   la sentinelle
```

`verifier-fonctionnel.mjs` s'appuie sur l'état **initial** du parc, donc lancez-le sur deux services fraîchement démarrés.
C'est aussi le contrôle à relancer **après** avoir instrumenté : instrumenter ne doit rien changer au comportement.
Les valeurs attendues sont dans `resources/ATTENDU.md`.

### Les scénarios avec la chaîne, et les scénarios ajoutés (étape C1)

On commence par les 21 contrôles, instrumentation comprise, sur deux services frais :

```
docker compose -f observabilite/docker-compose.yml up -d
node scripts/demarrer.mjs parc --agent          (terminal 1)
node scripts/demarrer.mjs locations --agent     (terminal 2)
node resources/verifier-fonctionnel.mjs
```

Puis `Ctrl-C` dans les deux terminaux, et la séquence suivante, **dans cet ordre**.
On redémarre la chaîne : Jaeger garde les traces en mémoire, et sans cela la liste des traces de `controler-traces.mjs` mêlerait celles de `verifier-fonctionnel.mjs` à celles des sept scénarios.

```
docker compose -f observabilite/docker-compose.yml down
docker compose -f observabilite/docker-compose.yml up -d
rm -rf journaux                                 (sous cmd : rmdir /s /q journaux)
node scripts/demarrer.mjs parc --agent          (terminal 1)
node scripts/demarrer.mjs locations --agent     (terminal 2)
mkdir -p preuves/scenarios preuves/traces preuves/journaux
node resources/scenarios.mjs > preuves/scenarios/scenarios-fournis.txt
node scripts/controler-journaux.mjs             (avant les scénarios ajoutés : il compte les sept)
node scripts/controler-traces.mjs > preuves/traces/controle-traces.txt   (avant aussi, voir plus bas)
node scripts/scenarios-ajoutes.mjs              (scénarios 8 et 9)
node scripts/diagnostiquer.mjs                  (étape C2, voir plus bas)
Ctrl-C dans le terminal 1 (le parc), puis :
node scripts/scenarios-ajoutes.mjs --parc-arrete   (scénario 10)
node scripts/demarrer.mjs parc --agent          (terminal 1, relancé)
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
rm -rf journaux                                 (sous cmd : rmdir /s /q journaux)
node scripts/demarrer.mjs parc --agent          (terminal 1)
node scripts/demarrer.mjs locations --agent     (terminal 2)
node resources/scenarios.mjs                    (d'abord, voir plus bas)
node scripts/diagnostiquer.mjs
node scripts/diagnostiquer.mjs --avec-409       (ajoute un refus 409 du parc)
node examples/lire-trace.mjs --trace <TraceId d'un rapport, lu dans la sortie>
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

## 8. Tests

```
mvn -f parc/pom.xml test               29 tests
mvn -f locations/pom.xml test          69 tests
cd frontend && npm test                40 tests
node --test scripts/test/*.test.mjs    132 tests
```

Les tests des services ne demandent ni réseau ni base externe.
`ServiceLocationsTest` n'utilise même pas Spring : le parc y est remplacé par un double de quelques lignes, et l'horloge par une horloge à pas fixe.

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
|-- scripts/
|   |-- demarrer.mjs           demarre un service, au premier plan
|   |-- scenarios-ajoutes.mjs  les scénarios 8 à 10, leurs traces et leurs lignes de journal
|   |-- diagnostiquer.mjs      le diagnostic de la lenteur et de l'échec (étape C2)
|   `-- lib.mjs                fonctions communes
|-- preuves/              (produit, non versionné) sorties des scénarios, des contrôles et des diagnostics
|-- resources/            (resources.zip) scenarios, controles, sentinelle, agent
|-- examples/             (examples.zip)  micro-exemple Java, deux lecteurs
|-- package.json          trois raccourcis : npm run parc, npm run locations, npm run frontend
`-- .gitignore
```

`resources/` et `examples/` viennent des deux autres archives (voir §0) ;
`starter.zip` ne les contient pas.
