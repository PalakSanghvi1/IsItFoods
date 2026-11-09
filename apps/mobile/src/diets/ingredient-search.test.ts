import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { searchIngredients } from './ingredient-search';

describe('searchIngredients', () => {
  it('finds an entry by its name or any label spelling, compared like the matcher compares', () => {
    for (const typed of ['Vinegar', 'vinegars', 'Distilled White Vinegar', 'apple cider vinegar']) {
      expect(searchIngredients(typed, kb).match?.ingredient.id).toBe('vinegar');
    }
    expect(searchIngredients('E 330', kb).match?.ingredient.id).toBe('fermentation_additives');
  });

  it('says which spelling matched when the entry has another name', () => {
    expect(searchIngredients('citric acid', kb).match).toMatchObject({
      ingredient: { id: 'fermentation_additives', name: 'Fermentation-made additives' },
      spelling: 'citric acid',
    });
    // The name already starts with what was typed.
    expect(searchIngredients('lecithin', kb).match).toEqual({
      ingredient: expect.objectContaining({ id: 'lecithin' }),
    });
  });

  it('suggests entries while a word is half typed, names first', () => {
    const { match, suggestions } = searchIngredients('vineg', kb);
    expect(match).toBeUndefined();
    expect(suggestions[0]?.ingredient.id).toBe('vinegar');
    expect(suggestions[0]?.spelling).toBeUndefined();
    expect(suggestions.length).toBeLessThanOrEqual(4);
    expect(new Set(suggestions.map((s) => s.ingredient.id)).size).toBe(suggestions.length);
  });

  it('matches the start of any word, not the middle of one', () => {
    const ids = searchIngredients('acid', kb, 50).suggestions.map((s) => s.ingredient.id);
    expect(ids).toContain('fermentation_additives');
    expect(searchIngredients('negar', kb).suggestions).toEqual([]);
  });

  it('finds nothing for empty or unknown text', () => {
    expect(searchIngredients('', kb)).toEqual({ suggestions: [] });
    expect(searchIngredients('  , ', kb)).toEqual({ suggestions: [] });
    expect(searchIngredients('unicorn dust', kb)).toEqual({ suggestions: [] });
  });
});
