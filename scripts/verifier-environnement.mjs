/**
 * Vérifie que la machine satisfait les exigences du TP 3 (§ 2 du sujet).
 *
 *     node scripts/verifier-environnement.mjs
 *
 * <p>On lit la version de chaque outil, puis on la compare à l'exigence.
 * Le code de sortie vaut 0 si tout est conforme, 1 sinon : un tiers qui
 * reconstruit le projet sait tout de suite si l'échec vient de sa machine.</p>
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Extrait le premier numéro de version « x.y.z » (ou « x.y ») d'un texte. */
export function extraireVersion(texte) {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(texte ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

/** Vrai si la version a est supérieure ou égale à b (comparaison composante par composante). */
export function auMoins(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

/**
 * Exigence d'Angular 21 sur Node : ^20.19 || ^22.12 || ^24.
 * Une version impaire (21, 23, 25) n'est pas prise en charge.
 */
export function nodeAccepte(v) {
  if (!v) return false;
  const [maj] = v;
  if (maj === 20) return auMoins(v, [20, 19, 0]);
  if (maj === 22) return auMoins(v, [22, 12, 0]);
  return maj === 24;
}

/** Les exigences, outil par outil : commande, et test sur la version lue. */
export const EXIGENCES = [
  { outil: 'java', cmd: ['java', '-version'], attendu: '17 ou plus',
    ok: (v) => v !== null && v[0] >= 17 },
  { outil: 'mvn', cmd: ['mvn', '-v'], attendu: '3.9 ou plus',
    ok: (v) => v !== null && auMoins(v, [3, 9, 0]) },
  { outil: 'node', cmd: ['node', '-v'], attendu: '^20.19 || ^22.12 || ^24',
    ok: nodeAccepte },
  { outil: 'npm', cmd: ['npm', '-v'], attendu: '10 ou plus',
    ok: (v) => v !== null && v[0] >= 10 },
  { outil: 'docker', cmd: ['docker', 'info', '--format', '{{.ServerVersion}}'],
    attendu: 'démon démarré', ok: (v) => v !== null },
  { outil: 'docker compose', cmd: ['docker', 'compose', 'version', '--short'],
    attendu: 'v2 ou plus', ok: (v) => v !== null && v[0] >= 2 },
];

/** Lance une commande et rend sa sortie (stdout + stderr), ou null si elle échoue. */
function sortieDe([commande, ...args]) {
  const r = spawnSync(commande, args, {
    encoding: 'utf8', shell: process.platform === 'win32',
  });
  //  Un code non nul (démon Docker arrêté, outil absent) vaut « introuvable » :
  //  on ne lit pas de version dans un message d'erreur.
  if (r.error || r.status !== 0) return null;
  //  `java -version` écrit sur la sortie d'erreur : on fusionne les deux.
  return `${r.stdout ?? ''}${r.stderr ?? ''}`;
}

function principal() {
  let echecs = 0;
  for (const e of EXIGENCES) {
    const version = extraireVersion(sortieDe(e.cmd));
    const ok = e.ok(version);
    if (!ok) echecs += 1;
    const lu = version ? version.join('.') : 'introuvable';
    console.log(`  ${ok ? 'OK  ' : 'ECHEC'} ${e.outil.padEnd(15)} ${lu.padEnd(10)} attendu : ${e.attendu}`);
  }
  console.log(echecs === 0 ? '\nOK : environnement conforme.'
    : `\nECHEC : ${echecs} exigence(s) non satisfaite(s).`);
  process.exitCode = echecs === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  principal();
}
