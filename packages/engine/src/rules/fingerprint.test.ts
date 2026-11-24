import { describe, expect, it } from 'vitest';
import { parseLabel } from '../parser/parse-label';
import { labelFingerprint, tidySpacing } from './fingerprint';

/**
 * Pairs of lists that differ in something the parser reads, each with what it reads differently.
 * Version 1 of the fingerprint gave each pair the same fingerprint.
 */
const READ_DIFFERENTLY: [string, string, string][] = [
  ['a footnote mark', 'Sugar, Salt. *Gelatin', 'Sugar, Salt. Gelatin'],
  ['a period', 'Sugar, Salt. Gelatin', 'Sugar, Salt Gelatin'],
  ['a colon', 'Filling: Sugar, Gelatin', 'Filling Sugar, Gelatin'],
  ['a slash', 'Canola/Soybean Oil, Salt', 'Canola Soybean Oil, Salt'],
  [
    'capitals',
    'Gelatin, Aspartame. *Phenylketonurics: CONTAINS PHENYLALANINE.',
    'Gelatin, Aspartame. *Phenylketonurics: contains phenylalanine.',
  ],
];

describe('labelFingerprint', () => {
  it.each(READ_DIFFERENTLY)('changes with %s, which changes what the parser reads', (_, a, b) => {
    expect(labelFingerprint(a)).not.toBe(labelFingerprint(b));
    expect(parseLabel(a)).not.toEqual(parseLabel(b));
  });

  it('changes with an ampersand, case anywhere, and the heading', () => {
    const base = labelFingerprint('Ingredients: Salt & Pepper, Sugar');
    expect(labelFingerprint('Ingredients: Salt Pepper, Sugar')).not.toBe(base);
    expect(labelFingerprint('Ingredients: Salt and Pepper, Sugar')).not.toBe(base);
    expect(labelFingerprint('INGREDIENTS: SALT & PEPPER, SUGAR')).not.toBe(base);
    expect(labelFingerprint('Salt & Pepper, Sugar')).not.toBe(base);
  });

  it('changes when an ingredient changes, moves, or moves into a group', () => {
    const base = labelFingerprint('Cheese (Milk, Salt), Whey');
    expect(labelFingerprint('Cheese (Milk, Salt), Lard')).not.toBe(base);
    expect(labelFingerprint('Whey, Cheese (Milk, Salt)')).not.toBe(base);
    expect(labelFingerprint('Cheese (Milk, Salt, Whey)')).not.toBe(base);
    expect(labelFingerprint('Cheese [Milk, Salt], Whey')).not.toBe(base);
  });

  it('ignores spacing: line breaks, tabs, doubled and no-break spaces, and spacing at the ends', () => {
    const base = labelFingerprint('Cheese (Milk, Salt), Whey. Contains: Milk.');
    expect(labelFingerprint('\n Cheese (Milk,\u00a0Salt),\n\tWhey.  Contains: Milk.\r\n')).toBe(
      base,
    );
    // Spacing that is there or not, rather than more or less of it, counts.
    expect(labelFingerprint('Cheese (Milk,Salt), Whey. Contains: Milk.')).not.toBe(base);
  });

  it('starts with its version, so a version 1 fingerprint never matches', () => {
    expect(labelFingerprint('Salt')).toMatch(/^v2:[0-9a-f]{16}$/);
    // Version 1 of "Salt": 16 hex digits.
    expect(labelFingerprint('Salt')).not.toMatch(/^[0-9a-f]{16}$/);
  });

  it('sees what the parser sees: tidying the spacing first never changes a parse', () => {
    for (const text of [
      ...READ_DIFFERENTLY.flat(),
      '\n500ii, Salt',
      '  Ingredients:\tSugar,\n Salt (INS 500 ii)  ',
      'Wheat flour,\u00a0sugar.\u2028May contain milk.',
    ]) {
      expect(parseLabel(tidySpacing(text))).toEqual(parseLabel(text));
    }
  });
});
