/**
 * Le journal du navigateur : une seule écriture console par événement, un nom
 * stable et des champs typés.
 */
import { TestBed } from '@angular/core/testing';

import { Journal } from './journal';

describe('Journal', () => {
  afterEach(() => vi.restoreAllMocks());

  it('ecrit un jalon en une seule ligne info, nom puis champs', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const journal = TestBed.inject(Journal);

    journal.info('geste.termine', { 'geste.nom': 'louer', 'geste.duree_ms': 42 });

    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith('geste.termine', {
      'geste.nom': 'louer',
      'geste.duree_ms': 42,
    });
  });

  it('ecrit un echec en une seule ligne warn', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const journal = TestBed.inject(Journal);

    journal.warn('geste.echec', { 'geste.nom': 'louer', 'echec.statut': 409 });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toEqual({ 'geste.nom': 'louer', 'echec.statut': 409 });
  });

  it('copie les champs : l appelant ne peut plus les modifier apres coup', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const champs: Record<string, string> = { 'geste.nom': 'louer' };

    TestBed.inject(Journal).info('geste.termine', champs);
    champs['geste.nom'] = 'autre';

    expect(info.mock.calls[0][1]).toEqual({ 'geste.nom': 'louer' });
  });
});
