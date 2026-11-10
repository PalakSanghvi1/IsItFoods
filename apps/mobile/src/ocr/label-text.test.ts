import { knowledgeBase as kb } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import { checkList, ingredientSection } from './label-text';

/** Lines as Apple Vision returns them from the back of a cracker box. */
const LINES = [
  'Nutrition Facts',
  'Serving size 30g',
  'INGREDIENTS: ENRICHED FLOUR (WHEAT',
  'FLOUR, NIACIN, REDUCED IRON), SUN-',
  'FLOWER OIL, SUGAR, SALT, MONO-',
  'AND DIGLYCERIDES, NATURAL FLAVOR.',
  'CONTAINS: WHEAT.',
  'DISTRIBUTED BY [BRAND] FOODS',
  'ANYTOWN, USA',
];

describe('ingredientSection', () => {
  it('takes the list from the heading to the line that starts something else', () => {
    expect(ingredientSection(LINES)).toBe(
      'ENRICHED FLOUR (WHEAT FLOUR, NIACIN, REDUCED IRON), SUNFLOWER OIL, SUGAR, SALT, ' +
        'MONO- AND DIGLYCERIDES, NATURAL FLAVOR. CONTAINS: WHEAT.',
    );
  });

  it('accepts other ways of printing the heading', () => {
    expect(ingredientSection(['Ingredients water, salt'])).toBe('water, salt');
    expect(ingredientSection(['Ingredient: water'])).toBe('water');
  });

  it('finds nothing without a heading', () => {
    expect(ingredientSection(['Nutrition Facts', 'Calories 120'])).toBeNull();
    expect(ingredientSection(['INGREDIENTS:'])).toBeNull();
  });
});

describe('checkList', () => {
  it('counts the ingredients and lists the ones the database doesn’t know', () => {
    expect(checkList(ingredientSection(LINES)!, kb)).toEqual({ ingredients: 8, unrecognized: [] });
    // A misread that the database can't match.
    expect(checkList('Water, sa1t, sugor.', kb)).toEqual({
      ingredients: 3,
      unrecognized: ['sa1t', 'sugor'],
    });
  });
});
