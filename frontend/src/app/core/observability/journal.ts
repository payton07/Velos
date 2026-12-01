/**
 * Le journal du navigateur (étape A2, grille A1, ligne 8).
 *
 * <p>Un événement a un nom stable (<code>geste.echec</code>) et des champs typés,
 * jamais une phrase construite. Chaque événement produit <b>une seule</b> écriture
 * sur la console : <code>console.info(nom, champs)</code>, que les outils du
 * navigateur affichent comme un objet que l'on peut déplier et filtrer.</p>
 *
 * <p>C'est l'unique endroit du frontal qui écrive un journal. Il ne lit pas le
 * contexte de trace : depuis l'étape B4, les identifiants (<code>trace_id</code>,
 * <code>span_id</code>) lui sont fournis par l'appelant, qui les tient depuis le
 * début du geste, parce qu'après un <code>await</code> le contexte courant est déjà
 * perdu.</p>
 */
import { Injectable } from '@angular/core';

/** Les valeurs admises : des types simples, jamais un objet entier. */
export type ValeurChamp = string | number | boolean;
export type Champs = Readonly<Record<string, ValeurChamp>>;

@Injectable({ providedIn: 'root' })
export class Journal {
  /** Un jalon : un geste de l'utilisateur qui a abouti. */
  info(evenement: string, champs: Champs = {}): void {
    console.info(evenement, { ...champs });
  }

  /** Un échec qui n'arrête pas l'application : elle reste utilisable. */
  warn(evenement: string, champs: Champs = {}): void {
    console.warn(evenement, { ...champs });
  }
}
