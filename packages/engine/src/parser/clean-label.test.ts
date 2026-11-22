import { describe, expect, it } from 'vitest';
import { cleanLabelText } from './clean-label';

describe('cleanLabelText', () => {
  it('leaves a list without package text alone, apart from spacing', () => {
    expect(cleanLabelText('Ingredients:  Water, Sugar,\nSalt.')).toEqual({
      text: 'Ingredients: Water, Sugar, Salt.',
      changed: false,
      usable: true,
    });
  });

  it('cuts off company text after the list, and what pointed to it', () => {
    expect(
      cleanLabelText(
        'Sugar, cocoa butter, milk. Distributed by [Brand] Foods, Anytown, ST 12345. www.example.com',
      ),
    ).toEqual({ text: 'Sugar, cocoa butter, milk.', changed: true, usable: true });
    expect(cleanLabelText('Cocoa powder, salt. Visit www.example.com').text).toBe(
      'Cocoa powder, salt.',
    );
  });

  it('keeps an allergen statement printed after the company text', () => {
    expect(
      cleanLabelText('Sugar, wheat flour. Manufactured for [Brand] Inc. Contains: wheat.').text,
    ).toBe('Sugar, wheat flour. Contains: wheat.');
  });

  it('drops a nutrition panel printed before the "Ingredients" heading, with or without a colon', () => {
    expect(
      cleanLabelText(
        'Nutrition Facts Serving size 1 cup Calories 120 Total Fat 2g Ingredients: Oats, sugar, salt.',
      ),
    ).toEqual({ text: 'Oats, sugar, salt.', changed: true, usable: true });
    expect(
      cleanLabelText('Nutrition Facts Serving size 2 tbsp Calories 35 Ingredients Water, Sugar.')
        .text,
    ).toBe('Water, Sugar.');
  });

  it('keeps a list that ended before a nutrition panel', () => {
    expect(
      cleanLabelText('Water, sugar, salt. Nutrition Facts Serving size 1 cup Calories 90'),
    ).toEqual({ text: 'Water, sugar, salt.', changed: true, usable: true });
  });

  it('gives up on a list with a nutrition panel mixed into it, which could hide an ingredient', () => {
    expect(
      cleanLabelText(
        'Enriched flour (wheat flour, niacin Nutrition Facts Serving size 2 cookies Calories 140 reduced iron), sugar, gelatin, salt',
      ).usable,
    ).toBe(false);
    // Ending with a period isn't enough when ingredients carry on after the panel.
    expect(
      cleanLabelText(
        'Water, sugar. Nutrition Facts Calories 90 Total Fat 0g Sodium 10mg gelatin, carmine, salt.',
      ).usable,
    ).toBe(false);
    // One ingredient after the panel is enough: the list may carry on, and it can decide a verdict.
    expect(cleanLabelText('Water. Nutrition Facts Calories 0. Gelatin.')).toEqual({
      text: 'Water.',
      changed: true,
      usable: false,
    });
    // So is one the database only partly recognizes, or one with a list of its own.
    expect(cleanLabelText('Water. Nutrition Facts Calories 0. Gelatin Mystery.')).toEqual({
      text: 'Water.',
      changed: true,
      usable: false,
    });
    expect(cleanLabelText('Water. Nutrition Facts Calories 0. Gelatin (Mystery).').usable).toBe(
      false,
    );
    expect(cleanLabelText('Water. Distributed by [Brand] Foods. Lard Zorble.').usable).toBe(false);
  });

  it('gives up when ingredients carry on after company text, or only package text is left', () => {
    expect(
      cleanLabelText('Water, salt, © [Brand] Foods 2024 sugar, gelatin, onion powder, garlic.')
        .usable,
    ).toBe(false);
    expect(cleanLabelText('Keep in a cool dry place. Distributed by [Brand] Foods.').usable).toBe(
      false,
    );
  });

  it('reads a misencoded "©" inside a word as part of the word', () => {
    const misencoded = 'Diced tomatoes, JalapÃ©no peppers, dried onion, dried garlic, salt.';
    expect(cleanLabelText(misencoded)).toEqual({
      text: misencoded,
      changed: false,
      usable: true,
    });
  });

  it('gives up on a supplement, whose facts panel holds its main ingredients', () => {
    expect(
      cleanLabelText(
        'Supplement Facts Serving size 1 capsule Vitamin D3 50 mcg Fish oil 1000 mg Other ingredients: cellulose, rice flour.',
      ).usable,
    ).toBe(false);
  });

  it('gives up when nothing but package text is left', () => {
    expect(cleanLabelText('Nutrition Facts Calories 100 Total Fat 2g Sodium 40mg').usable).toBe(
      false,
    );
  });

  it('ignores nutrition words in footnotes and in the ingredients themselves', () => {
    const footnote = 'Sugar, palm oil*, salt. *Adds a trivial amount of total fat.';
    expect(cleanLabelText(footnote)).toEqual({ text: footnote, changed: false, usable: true });
    const servings = 'Sorbitol (limit to 1-2 servings per day), sugar, salt.';
    expect(cleanLabelText(servings)).toEqual({ text: servings, changed: false, usable: true });
  });
});
