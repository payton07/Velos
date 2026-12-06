/**
 * Instrumentation par transformation de source, avec Spoon (bonus D1).
 *
 *     node scripts/instrumenter-spoon.mjs [tous|parc|locations]
 *
 * <p>Pour chaque service : construit l'outil (outils/instrumenteur-spoon), calcule le
 * classpath du service avec Maven, applique la règle R-D1 sur une copie du module
 * (target/spoon/&lt;service&gt;/), puis construit cette copie avec ses tests
 * (mvn clean package). Il prouve ensuite, sur le modèle, que la copie ne diffère de
 * l'original que par les annotations de la règle (option --verifier de l'outil), et garde
 * le diff texte (git diff --no-index) comme preuve informative.
 * Il applique aussi la règle naïve, sans les deux gardes, pour chiffrer ce qu'elles
 * évitent (rapport seul).</p>
 *
 * <p>Il ne touche jamais parc/ ni locations/ : il vérifie avant et après que
 * `git status --porcelain parc locations` est vide.</p>
 *
 * <p>Il écrit, seulement en code 0 et après avoir vérifié qu'aucune ne contient le mot
 * de passe ni l'adresse du jeu d'essai, ses preuves dans preuves/spoon/ :
 * &lt;service&gt;.diff, &lt;service&gt;-regle.txt et .json, &lt;service&gt;-naif.txt,
 * &lt;service&gt;-verification.txt.</p>
 *
 * <p>Code de sortie : 0 si chaque copie se construit avec autant de tests qu'à l'origine
 * (44 pour le parc, 76 pour les locations), tous réussis, et si la vérification par le
 * modèle rend 0 ; 1 sinon,
 * ou s'il y a une fuite ; 2 si l'environnement ne le permet pas (sources d'origine
 * modifiées, outil qui ne se construit pas, classpath introuvable).</p>
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RACINE } from './lib.mjs';
import { fuites } from './requetes-hostiles.mjs';

/** Le nombre de tests de chaque service, celui du §5 : la copie doit avoir le même. */
export const TESTS_ATTENDUS = { parc: 44, locations: 76 };

export const OUTIL = path.join(RACINE, 'outils', 'instrumenteur-spoon');
export const JAR_OUTIL = path.join(OUTIL, 'target', 'instrumenteur-spoon.jar');
export const DOSSIER_SPOON = path.join(RACINE, 'target', 'spoon');
export const DOSSIER_PREUVES_SPOON = path.join(RACINE, 'preuves', 'spoon');


/** Les services à traiter, d'après l'argument. */
export function projetsDe(argument = 'tous') {
  if (argument === 'tous') return ['parc', 'locations'];
  if (Object.hasOwn(TESTS_ATTENDUS, argument)) return [argument];
  throw new Error(`argument inconnu : ${argument} (tous, parc ou locations)`);
}

/** Les chemins d'un service, relatifs à la racine quand ils apparaissent dans une sortie. */
export function chemins(projet) {
  return {
    copie: path.join(DOSSIER_SPOON, projet),
    classpath: path.join(DOSSIER_SPOON, `${projet}.classpath`),
    rapportRegle: path.join(DOSSIER_SPOON, `${projet}-regle`),
    rapportNaif: path.join(DOSSIER_SPOON, `${projet}-naif`),
    diff: path.join(DOSSIER_PREUVES_SPOON, `${projet}.diff`),
    preuveRegle: path.join(DOSSIER_PREUVES_SPOON, `${projet}-regle`),
    preuveNaif: path.join(DOSSIER_PREUVES_SPOON, `${projet}-naif.txt`),
    preuveVerification: path.join(DOSSIER_PREUVES_SPOON, `${projet}-verification.txt`),
  };
}

/**
 * Le résumé des tests de Maven : la dernière ligne « Tests run » sans « in » (celle du
 * bloc Results), ou null si Maven n'en a pas écrit.
 */
export function lireTestsRun(sortieMaven) {
  const lignes = sortieMaven.split(/\r?\n/).filter((l) => /Tests run: \d+/.test(l) && !/ -- in /.test(l));
  const derniere = lignes.at(-1);
  if (!derniere) return null;
  const nombre = (cle) => Number(derniere.match(new RegExp(`${cle}: (\\d+)`))?.[1] ?? NaN);
  return { run: nombre('Tests run'), failures: nombre('Failures'), errors: nombre('Errors'), skipped: nombre('Skipped') };
}

/**
 * Compte les lignes d'un diff unifié (git diff --no-index -U0). Informatif seulement :
 * l'imprimante de Spoon réimprime l'unité entière, le diff texte montre donc aussi la
 * mise en forme qu'elle a changée ; c'est la vérification par le modèle qui fait foi.
 *
 * @return { fichiers, ajouts, retraits, annotations: [noms de span sur les lignes ajoutées] }
 */
export function analyserDiff(texte) {
  const r = { fichiers: 0, ajouts: 0, retraits: 0, annotations: [] };
  for (const ligne of texte.split('\n')) {
    if (ligne.startsWith('diff --git')) r.fichiers += 1;
    else if (ligne.startsWith('+++') || ligne.startsWith('---')) continue;
    else if (ligne.startsWith('+')) {
      r.ajouts += 1;
      const annotation = ligne.match(/@WithSpan\("([a-z]+(?:\.[a-z_]+)+)"\)/);
      if (annotation) r.annotations.push(annotation[1]);
    } else if (ligne.startsWith('-')) {
      r.retraits += 1;
    }
  }
  return r;
}

/**
 * Le verdict d'un service.
 *
 * @param p { projet, tests (lireTestsRun, ou null si la copie ne se construit pas),
 *            verification: { code, sortie } (outil --verifier), annoteesRapport, annoteesVerifiees }
 * @return la liste des échecs, vide si tout est conforme
 */
export function verifierProjet({ projet, tests, verification, annoteesRapport, annoteesVerifiees }) {
  const echecs = [];
  const attendu = TESTS_ATTENDUS[projet];
  if (!tests) echecs.push('Maven n\'a écrit aucun résumé de tests : la copie ne se construit pas');
  else if (tests.run !== attendu || tests.failures !== 0 || tests.errors !== 0) {
    echecs.push(`tests de la copie : ${tests.run} lancés (attendu ${attendu}), ${tests.failures} échec(s), ${tests.errors} erreur(s)`);
  }
  if (verification.code !== 0) {
    echecs.push(`la vérification par le modèle a rendu ${verification.code} : ${verification.sortie.split('\n').filter((l) => l.startsWith('ECART')).join(' ; ') || 'voir sa sortie'}`);
  }
  const triees = (x) => [...x].sort().join(',');
  if (triees(annoteesVerifiees) !== triees(annoteesRapport)) {
    echecs.push(`annotations vérifiées (${annoteesVerifiees.join(', ')}) différentes de celles du rapport (${annoteesRapport.join(', ')})`);
  }
  return echecs;
}

/** Les noms de span que la vérification a trouvés et retirés (lignes « ANNOTEE ... @WithSpan("...") »). */
export function annoteesVerifiees(sortie) {
  return sortie.split('\n').map((l) => l.match(/^ANNOTEE .*@WithSpan\("([^"]+)"\)/)?.[1]).filter(Boolean);
}

/** Le code de sortie : 2 avant toute transformation, 1 pour un échec ou une fuite, 0 sinon. */
export function codeDeSortie({ environnement = false, echecs = 0, fuite = false } = {}) {
  if (environnement) return 2;
  return echecs > 0 || fuite ? 1 : 0;
}

/** Les noms de span annotés, lus dans le rapport JSON de l'outil. */
export function annoteesDuRapport(json) {
  return JSON.parse(json).decisions.filter((d) => d.decision === 'annotee').map((d) => d.nomSpan);
}

const relatif = (p) => path.relative(RACINE, p).split(path.sep).join('/');

function lancer(commande, args, { silencieux = true } = {}) {
  const r = spawnSync(commande, args, { cwd: RACINE, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32' && commande === 'mvn' });
  if (!silencieux) process.stdout.write(r.stdout ?? '');
  return { code: r.status, sortie: `${r.stdout ?? ''}${r.stderr ?? ''}`, erreur: r.error };
}

function sourcesIntactes() {
  const r = lancer('git', ['status', '--porcelain', '--', 'parc', 'locations']);
  return r.code === 0 && r.sortie.trim() === '';
}

async function principal() {
  let projets;
  try {
    projets = projetsDe(process.argv[2]);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
    return;
  }
  if (!sourcesIntactes()) {
    console.error('parc/ ou locations/ a des modifications (git status --porcelain parc locations) : on ne transforme qu\'un état propre.');
    process.exitCode = 2;
    return;
  }

  console.log('--- construction de l\'outil (mvn package, avec ses tests) ---');
  const outil = lancer('mvn', ['-q', '-f', relatif(path.join(OUTIL, 'pom.xml')), 'package']);
  if (outil.code !== 0 || !fs.existsSync(JAR_OUTIL)) {
    console.error(outil.sortie.split('\n').filter((l) => /ERROR|FAIL/.test(l)).slice(0, 15).join('\n'));
    console.error('ECHEC : l\'outil ne se construit pas.');
    process.exitCode = 2;
    return;
  }
  console.log(`OK    ${relatif(JAR_OUTIL)}`);

  const resultats = [];
  const fichiers = new Map();
  for (const projet of projets) {
    const c = chemins(projet);
    console.log(`\n=== ${projet} ===`);
    fs.mkdirSync(DOSSIER_SPOON, { recursive: true });
    const cp = lancer('mvn', ['-q', '-f', `${projet}/pom.xml`, 'dependency:build-classpath',
      `-Dmdep.outputFile=${c.classpath}`]);
    if (cp.code !== 0 || !fs.existsSync(c.classpath)) {
      console.error(`ECHEC : classpath de ${projet} introuvable.\n${cp.sortie.slice(-2000)}`);
      process.exitCode = 2;
      return;
    }
    const classpath = fs.readFileSync(c.classpath, 'utf8').trim();

    fs.rmSync(c.copie, { recursive: true, force: true });
    const regle = lancer('java', ['-jar', JAR_OUTIL, '--source', projet, '--sortie', c.copie,
      '--rapport', c.rapportRegle, '--classpath', classpath]);
    if (regle.code !== 0) {
      console.error(`ECHEC : l'outil a rendu ${regle.code}.\n${regle.sortie.slice(-3000)}`);
      process.exitCode = regle.code === 2 ? 2 : 1;
      return;
    }
    const naif = lancer('java', ['-jar', JAR_OUTIL, '--sans-garde', '--source', projet,
      '--rapport', c.rapportNaif, '--classpath', classpath]);
    if (naif.code !== 0) {
      console.error(`ECHEC : la règle naïve a rendu ${naif.code}.\n${naif.sortie.slice(-3000)}`);
      process.exitCode = 1;
      return;
    }
    const texteRegle = fs.readFileSync(`${c.rapportRegle}.txt`, 'utf8');
    const jsonRegle = fs.readFileSync(`${c.rapportRegle}.json`, 'utf8');
    const texteNaif = fs.readFileSync(`${c.rapportNaif}.txt`, 'utf8');
    for (const l of texteRegle.split('\n').filter((x) => /^(ANNOTEE|Totaux)/.test(x))) console.log(`  ${l}`);
    const totalNaif = texteNaif.split('\n').find((x) => x.startsWith('Totaux')) ?? '';
    console.log(`  règle naïve : ${totalNaif.replace('Totaux : ', '')}`);

    console.log(`--- mvn clean package de la copie ${relatif(c.copie)} ---`);
    const build = lancer('mvn', ['-f', relatif(path.join(c.copie, 'pom.xml')), 'clean', 'package']);
    const tests = lireTestsRun(build.sortie);
    const construit = build.code === 0 && /BUILD SUCCESS/.test(build.sortie);
    console.log(`  ${tests ? `Tests run: ${tests.run}, Failures: ${tests.failures}, Errors: ${tests.errors}, Skipped: ${tests.skipped}` : 'aucun résumé de tests'}`
      + `   ${construit ? 'BUILD SUCCESS' : 'BUILD FAILURE'}`);

    //  git diff --no-index rend 1 quand il y a des différences : ce n'est pas une erreur.
    const d = lancer('git', ['diff', '--no-index', '-U0', '--', `${projet}/src`, `${relatif(c.copie)}/src`]);
    if (d.code !== 0 && d.code !== 1) {
      console.error(`ECHEC : git diff a rendu ${d.code}.\n${d.sortie}`);
      process.exitCode = 2;
      return;
    }
    const diff = analyserDiff(d.sortie);
    console.log(`  diff texte (informatif) : ${diff.fichiers} fichier(s), ${diff.ajouts} ligne(s) ajoutée(s), `
      + `${diff.retraits} retirée(s), dont ${diff.annotations.length} annotation(s) @WithSpan`);

    console.log('--- vérification par le modèle (outil --verifier) ---');
    const v = lancer('java', ['-jar', JAR_OUTIL, '--verifier', '--source', projet, '--sortie', c.copie,
      '--classpath', classpath]);
    const sortieVerification = v.sortie.split('\n').filter((l) => !l.startsWith('SLF4J')).join('\n').trim();
    for (const l of sortieVerification.split('\n')) console.log(`  ${l}`);
    const echecs = verifierProjet({ projet, tests: construit ? tests : null,
      verification: { code: v.code, sortie: sortieVerification },
      annoteesRapport: annoteesDuRapport(jsonRegle), annoteesVerifiees: annoteesVerifiees(sortieVerification) });
    for (const e of echecs) console.log(`  ECHEC ${e}`);
    if (echecs.length === 0) {
      console.log(`  OK    ${projet} : copie construite, ${tests.run} tests réussis, identique à l'original au modèle près des annotations`);
    }
    resultats.push({ projet, echecs });

    fichiers.set(c.diff, d.sortie);
    fichiers.set(`${c.preuveRegle}.txt`, texteRegle);
    fichiers.set(`${c.preuveRegle}.json`, jsonRegle);
    fichiers.set(c.preuveNaif, texteNaif);
    fichiers.set(c.preuveVerification, `${sortieVerification}\n`);
  }

  const intactes = sourcesIntactes();
  if (!intactes) console.log('\nECHEC : parc/ ou locations/ ont changé pendant l\'exécution.');
  const trouvees = [...fichiers.values()].flatMap((x) => fuites(x));
  const nbEchecs = resultats.reduce((n, r) => n + r.echecs.length, 0) + (intactes ? 0 : 1);
  const code = codeDeSortie({ echecs: nbEchecs, fuite: trouvees.length > 0 });
  if (trouvees.length > 0) {
    console.log(`\nECHEC : les preuves contiendraient une donnée saisie (${[...new Set(trouvees)].length} motif(s)) ; rien n'est écrit.`);
  } else if (code === 0) {
    //  On ne remplace que les preuves des services traités.
    fs.mkdirSync(DOSSIER_PREUVES_SPOON, { recursive: true });
    for (const [chemin, x] of fichiers) fs.writeFileSync(chemin, x, 'utf8');
    console.log(`\nOK : ${projets.join(' et ')} transformé(s), construit(s) et testé(s) ; sources d'origine intactes.`);
    console.log(`Preuves dans ${relatif(DOSSIER_PREUVES_SPOON)}/ : ${[...fichiers.keys()].map((f) => path.basename(f)).join(', ')}.`);
  } else {
    console.log('\nECHEC : voir les lignes ECHEC ci-dessus. Rien n\'est écrit : les preuves précédentes sont gardées.');
  }
  process.exitCode = code;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await principal();
}
