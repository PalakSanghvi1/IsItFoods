import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { lookUpIngredients } from './lookup';

const first = (query: string) => lookUpIngredients(query, kb).rows[0];

describe('lookUpIngredients', () => {
  it('opens whey and mono- and diglycerides by any of their spellings (done when, step 4.8d)', () => {
    expect(first('whey')?.ingredient.id).toBe('whey');
    for (const typed of [
      'mono and diglycerides',
      'Mono- & Diglycerides',
      'MONO AND DIGLYCERIDES',
      'monoglycerides',
      'E471',
      'E-471',
      'INS 471',
      '471',
    ]) {
      expect(first(typed)?.ingredient.id, typed).toBe('mono_diglycerides');
    }
  });

  it('finds every entry by its name and by every one of its label spellings', () => {
    for (const ingredient of kb.ingredients) {
      for (const typed of [ingredient.name, ...ingredient.aliases]) {
        const ids = lookUpIngredients(typed, kb).rows.map((r) => r.ingredient.id);
        expect(ids, typed).toContain(ingredient.id);
      }
    }
  });

  it('says which spelling found an entry with another name', () => {
    expect(first('citric acid')).toMatchObject({
      ingredient: { id: 'fermentation_additives' },
      spelling: 'citric acid',
    });
    expect(first('INS 500ii')).toMatchObject({ ingredient: { id: 'mineral_salts' } });
    expect(first('whey')?.spelling).toBeUndefined();
  });

  it('reads a qualifier as a label would: "soy lecithin" is lecithin from a plant', () => {
    for (const typed of ['soy lecithin', 'lecithin (soy)', 'Sunflower Lecithin']) {
      const row = first(typed);
      expect(row?.ingredient.id, typed).toBe('lecithin');
      expect(row?.narrowing, typed).toMatchObject({
        phrase: typed,
        qualifiers: [{ labels: ['Names the plant it comes from'] }],
        mayComeFrom: ['Other plants'],
        ruledOut: ['Eggs'],
      });
    }
    // On its own, lecithin isn't narrowed.
    expect(first('lecithin')?.narrowing).toBeUndefined();
  });

  it('never narrows when the text is more than one clean ingredient', () => {
    // Options, other ingredients, unknown words and bracket problems change what a verdict is
    // about, so each entry found is offered on its own terms.
    for (const typed of [
      'soy and/or sunflower lecithin',
      'soy lecithin, gelatin',
      'soy lecithin mystery',
      'soy lecithin (',
    ]) {
      const rows = lookUpIngredients(typed, kb).rows;
      expect(
        rows.map((r) => r.ingredient.id),
        typed,
      ).toContain('lecithin');
      expect(
        rows.every((r) => r.narrowing === undefined),
        typed,
      ).toBe(true);
    }
    expect(lookUpIngredients('soy lecithin, gelatin', kb).rows.map((r) => r.ingredient.id)).toEqual(
      ['lecithin', 'gelatin'],
    );
  });

  it('says when the text reads as a list, whose entries are judged one by one', () => {
    for (const typed of [
      'soy lecithin, gelatin',
      'soy and/or sunflower lecithin',
      'salt (sugar',
      'whey. Contains: milk',
    ]) {
      expect(lookUpIngredients(typed, kb).asList, typed).toBe(true);
    }
    // A spelling with a bracket still being typed is that spelling.
    expect(first('salt (')?.ingredient.id).toBe('salt');
    expect(lookUpIngredients('salt (', kb).asList).toBe(false);
  });

  it('passes on what the matcher noted', () => {
    expect(first('vegan butter')).toMatchObject({
      ingredient: { id: 'butter' },
      warnings: ['"vegan" contradicts Butter, so it was ignored'],
    });
  });

  it('suggests entries while a word is half typed, without calling it unrecognized', () => {
    expect(lookUpIngredients('vineg', kb)).toMatchObject({
      rows: [{ ingredient: { id: 'vinegar' } }],
      unrecognized: [],
    });
    expect(first('mono and digl')?.ingredient.id).toBe('mono_diglycerides');
    const typing = lookUpIngredients('soy lec', kb);
    expect(typing.rows.map((r) => r.ingredient.id)).toContain('lecithin');
    expect(typing.unrecognized).toEqual([]);
  });

  it('reports words the database doesn’t know beside what it found', () => {
    expect(lookUpIngredients('whey mystery', kb)).toMatchObject({
      rows: [{ ingredient: { id: 'whey' } }],
      unrecognized: ['mystery'],
    });
  });

  it('lists each entry once, best first, up to the limit', () => {
    const rows = lookUpIngredients('vegetable', kb).rows;
    expect(rows.length).toBeLessThanOrEqual(8);
    expect(new Set(rows.map((r) => r.ingredient.id)).size).toBe(rows.length);
    expect(lookUpIngredients('vegetable', kb, 3).rows).toHaveLength(3);
  });

  it('finds nothing for empty or unknown text', () => {
    expect(lookUpIngredients('', kb)).toEqual({ rows: [], unrecognized: [], asList: false });
    expect(lookUpIngredients('  , ', kb)).toEqual({ rows: [], unrecognized: [], asList: false });
    expect(lookUpIngredients('unicorn dust', kb)).toEqual({
      rows: [],
      unrecognized: [],
      asList: false,
    });
  });
});
