import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  setDietEnabled,
  setOverride,
  setSetting,
  type Preferences,
} from '../diets/preferences';
import { entryAcrossDiets, readAlone } from './entry';

/** Only these diets checked, at their default presets. */
function checking(...diets: string[]): Preferences {
  return diets.reduce((p, d) => setDietEnabled(p, d, true), defaultPreferences(kb));
}

/** Each checked diet's verdict for the entry. */
function verdicts(id: string, prefs: Preferences, phrase?: string): Record<string, string> {
  return Object.fromEntries(
    entryAcrossDiets(id, prefs, kb, phrase).diets.map((d) => [d.dietId, d.verdict]),
  );
}

describe('entryAcrossDiets', () => {
  const all = checking('vegetarian', 'vegan', 'jain');

  it('judges the entry for each checked diet, and only those', () => {
    expect(verdicts('gelatin', all)).toEqual({ vegetarian: 'no', vegan: 'no', jain: 'no' });
    expect(verdicts('mono_diglycerides', all)).toEqual({
      vegetarian: 'cant_confirm',
      vegan: 'cant_confirm',
      jain: 'cant_confirm',
    });
    expect(verdicts('honey', all)).toEqual({ vegetarian: 'yes', vegan: 'no', jain: 'no' });
    expect(verdicts('gelatin', checking('vegan'))).toEqual({ vegan: 'no' });
    expect(entryAcrossDiets('gelatin', all, kb).diets.map((d) => d.name)).toEqual([
      'Vegetarian',
      'Vegan',
      'Jain · Standard',
    ]);
  });

  it('follows the shopper’s settings, and names the one that decides', () => {
    const vegetarian = checking('vegetarian');
    expect(verdicts('whey', vegetarian)).toEqual({ vegetarian: 'cant_confirm' });
    expect(entryAcrossDiets('whey', vegetarian, kb).diets[0]?.settings).toEqual([
      { id: 'veg_avoid_rennet_byproducts', label: 'Avoid whey/lactose from animal-rennet cheese' },
    ]);
    const relaxed = setSetting(vegetarian, kb, 'vegetarian', 'veg_avoid_rennet_byproducts', false);
    expect(verdicts('whey', relaxed)).toEqual({ vegetarian: 'yes' });
  });

  it('says what a diet always avoids, whatever the settings', () => {
    const [vegan] = entryAcrossDiets('gelatin', checking('vegan'), kb).diets;
    expect(vegan?.alwaysAvoided).toEqual(['Meat, fish & slaughter by-products']);
  });

  it('applies the shopper’s override, and says so', () => {
    const prefs = setOverride(checking('vegetarian'), 'gelatin', 'allow');
    const [vegetarian] = entryAcrossDiets('gelatin', prefs, kb).diets;
    expect(vegetarian).toMatchObject({ verdict: 'yes', override: 'allow' });
  });

  it('judges a narrowed phrase as typed, and says what the qualifier ruled out', () => {
    const vegan = checking('vegan');
    expect(verdicts('lecithin', vegan)).toEqual({ vegan: 'cant_confirm' });
    expect(verdicts('lecithin', vegan, 'soy lecithin')).toEqual({ vegan: 'yes' });
    expect(entryAcrossDiets('lecithin', vegan, kb, 'soy lecithin').narrowing).toEqual({
      phrase: 'soy lecithin',
      qualifiers: [{ text: 'soy', labels: ['Names the plant it comes from'] }],
      alwaysContains: [],
      mayComeFrom: ['Other plants'],
      ruledOut: ['Eggs'],
    });
  });

  it('judges the entry itself when the phrase isn’t this entry alone, narrowed', () => {
    const vegan = checking('vegan');
    for (const phrase of ['lecithin', 'soy lecithin, gelatin', 'soy lecithin mystery', 'whey']) {
      const result = entryAcrossDiets('lecithin', vegan, kb, phrase);
      expect(result.narrowing, phrase).toBeUndefined();
      expect(result.diets[0]?.verdict, phrase).toBe('cant_confirm');
    }
  });

  it('has nothing to say about an entry that isn’t in the database', () => {
    expect(entryAcrossDiets('unicorn_dust', all, kb)).toEqual({ diets: [] });
  });
});

describe('readAlone', () => {
  it('reads one fully recognized ingredient, with a describing parenthetical', () => {
    expect(readAlone('soy lecithin', kb)?.match.ingredientId).toBe('lecithin');
    expect(readAlone('lecithin (soy)', kb)?.match.ingredientId).toBe('lecithin');
  });

  it('refuses anything that would change what the verdict is about', () => {
    for (const phrase of [
      'salt, sugar',
      'lard and/or soybean oil',
      'soy lecithin mystery',
      'cheese (milk, salt)',
      'vegan butter',
      'whey. Contains: milk',
      'whey. May contain egg',
      'whey (',
      '',
    ]) {
      expect(readAlone(phrase, kb), phrase).toBeUndefined();
    }
  });
});
