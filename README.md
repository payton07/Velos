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

---

## 8. Tests

```
mvn -f parc/pom.xml test               29 tests
mvn -f locations/pom.xml test          69 tests
cd frontend && npm test                40 tests
node --test scripts/test/*.test.mjs    99 tests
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
|   |-- demarrer.mjs      demarre un service, au premier plan
|   `-- lib.mjs           fonctions communes
|-- resources/            (resources.zip) scenarios, controles, sentinelle, agent
|-- examples/             (examples.zip)  micro-exemple Java, deux lecteurs
|-- package.json          trois raccourcis : npm run parc, npm run locations, npm run frontend
`-- .gitignore
```

`resources/` et `examples/` viennent des deux autres archives (voir §0) ;
`starter.zip` ne les contient pas.
