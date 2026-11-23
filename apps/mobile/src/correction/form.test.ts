import { knowledgeBase as kb, type SourceRule } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  setDietEnabled,
  setOverride,
  type Preferences,
} from '../diets/preferences';
import { judgeProduct } from '../scan/product';
import {
  BAD_LINK,
  claimOptions,
  claimSubjects,
  correctionProblem,
  directionNote,
  normalizeLink,
  NEEDS_EVIDENCE,
  NEEDS_NOTE,
  SAFER_NOTE,
  scopeOptions,
  STRICTER_NOTE,
  verdictsLine,
  wouldBeLine,
  type ClaimOption,
  type CorrectionDraft,
} from './form';

/** Only these diets checked, at their default presets. */
function checking(...diets: string[]): Preferences {
  return diets.reduce((p, d) => setDietEnabled(p, d, true), defaultPreferences(kb));
}

const CRACKERS =
  'Enriched wheat flour (wheat flour, niacin), vegetable oil (soybean, palm), salt, whey, ' +
  'onion powder, natural flavors, gelatin, soy lecithin.';

describe('claimSubjects', () => {
  it('offers the ingredients a claim can settle, those with something to check first', () => {
    const prefs = checking('vegetarian', 'jain');
    const subjects = claimSubjects(judgeProduct(CRACKERS, prefs, kb), kb);
    const ids = subjects.map((s) => s.entryId);
    // Whey and natural flavors are Can't confirm; lecithin, settled by "soy", is Yes for both.
    expect(ids.slice(0, 2)).toEqual(['whey', 'natural_flavors']);
    expect(ids).toContain('lecithin');
    // Gelatin and onion always come from the same kind of place: nothing to claim about them.
    expect(ids).not.toContain('gelatin');
    expect(ids).not.toContain('onion');
    expect(subjects[0]).toEqual({
      entryId: 'whey',
      name: 'Whey',
      verdicts: [
        { diet: 'Vegetarian', verdict: 'cant_confirm' },
        { diet: 'Jain · Standard', verdict: 'cant_confirm' },
      ],
    });
  });
});

describe('claimOptions', () => {
  it('offers each place the ingredient can come from, in the database’s words', () => {
    const options = claimOptions('whey', checking('vegetarian', 'vegan'), kb);
    expect(options.map((o) => [o.category, o.label])).toEqual([
      ['rennet_byproduct', 'Whey/lactose from animal-rennet cheese'],
      ['fermentation_additive', 'Purified additives made by fermentation'],
    ]);
  });

  it('says what each checked diet would make of the ingredient if the claim is true', () => {
    const [animal, microbial] = claimOptions('whey', checking('vegetarian', 'vegan'), kb);
    expect(animal!.wouldBe).toEqual([
      { diet: 'Vegetarian', verdict: 'no' },
      { diet: 'Vegan', verdict: 'no' },
    ]);
    // Vegans still avoid whey: it's milk.
    expect(microbial!.wouldBe).toEqual([
      { diet: 'Vegetarian', verdict: 'yes' },
      { diet: 'Vegan', verdict: 'no' },
    ]);
  });

  it('uses the shopper’s own overrides', () => {
    const prefs = setOverride(checking('vegetarian'), 'whey', 'allow');
    const [animal] = claimOptions('whey', prefs, kb);
    expect(animal!.wouldBe).toEqual([{ diet: 'Vegetarian', verdict: 'yes' }]);
  });

  it('says from the rules engine which claims need evidence', () => {
    const [egg] = claimOptions('lecithin', checking('vegan'), kb).filter(
      (o) => o.category === 'egg',
    );
    expect(egg).toMatchObject({ direction: 'stricter', needsEvidence: false });
    const plant = claimOptions('lecithin', checking('vegan'), kb).find(
      (o) => o.category === 'plant',
    );
    expect(plant).toMatchObject({ direction: 'safer', needsEvidence: true });
    expect(directionNote(egg!)).toBe(STRICTER_NOTE);
    expect(directionNote(plant!)).toBe(SAFER_NOTE);
  });

  it('compares with the downloaded active rules too, as the server does', () => {
    // Egg lecithin can only be stricter than the database's list, but not than a rule (for some
    // other product) saying it comes from slaughter by-products.
    const rule: SourceRule = {
      id: 'rule-1',
      scope: 'brand',
      scopeId: 'brand-1',
      market: 'US',
      ingredient: 'lecithin',
      comesFrom: ['slaughter'],
      verifiedLabels: [],
      evidence: { kind: 'manufacturer_statement', date: '2026-11-01' },
    };
    const unrelated = {
      ...rule,
      id: 'rule-2',
      ingredient: 'whey',
      comesFrom: ['rennet_byproduct'],
    };
    const egg = claimOptions('lecithin', checking('vegetarian'), kb, [rule, unrelated]).find(
      (o) => o.category === 'egg',
    );
    expect(egg).toMatchObject({ direction: 'mixed', needsEvidence: true });
    expect(directionNote(egg!)).toBe(SAFER_NOTE);
  });

  it('has nothing to offer for an ingredient that isn’t in the database', () => {
    expect(claimOptions('unobtanium', checking('vegan'), kb)).toEqual([]);
  });
});

describe('lines', () => {
  it('names each diet with its verdict', () => {
    const lines = [
      { diet: 'Vegetarian', verdict: 'yes' as const },
      { diet: 'Jain · Standard', verdict: 'no' as const },
    ];
    expect(wouldBeLine('Whey', lines)).toBe('Whey would be: Vegetarian Yes · Jain · Standard No');
    expect(verdictsLine(lines)).toBe('Vegetarian: Yes · Jain · Standard: No');
  });
});

describe('scopeOptions', () => {
  it('offers the brand only when we know it', () => {
    expect(scopeOptions('Acme').map((o) => o.label)).toEqual([
      'Just this product',
      'Acme products like this one',
      'Everything from Acme',
    ]);
    expect(scopeOptions(null)).toEqual([{ scope: 'product', label: 'Just this product' }]);
  });
});

describe('normalizeLink', () => {
  it('adds https:// when it was left out, and refuses what isn’t a web address', () => {
    expect(normalizeLink('  ')).toBeNull();
    expect(normalizeLink(' example.com/faq ')).toBe('https://example.com/faq');
    expect(normalizeLink('http://example.com')).toBe('http://example.com');
    expect(normalizeLink('javascript:alert(1)')).toBeUndefined();
    expect(normalizeLink('not a link')).toBeUndefined();
    expect(normalizeLink('localhost')).toBeUndefined();
  });
});

describe('correctionProblem', () => {
  const stricter: ClaimOption = {
    category: 'egg',
    label: 'Eggs',
    wouldBe: [],
    direction: 'stricter',
    needsEvidence: false,
  };
  const safer: ClaimOption = { ...stricter, direction: 'safer', needsEvidence: true };
  const draft = (d: Partial<CorrectionDraft>): CorrectionDraft => ({
    subject: 'lecithin',
    claim: 'egg',
    hasPhoto: false,
    link: '',
    note: '',
    ...d,
  });

  it('sends a claim that can only be stricter without evidence', () => {
    expect(correctionProblem(draft({}), stricter)).toBeNull();
  });

  it('asks for evidence for a claim that could make a verdict less strict', () => {
    expect(correctionProblem(draft({ note: '  ' }), safer)).toBe(NEEDS_EVIDENCE);
    expect(correctionProblem(draft({ hasPhoto: true }), safer)).toBeNull();
    expect(correctionProblem(draft({ link: 'example.com' }), safer)).toBeNull();
    expect(correctionProblem(draft({ note: 'They said so' }), safer)).toBeNull();
  });

  it('asks for an explanation for something else, even with a photo', () => {
    expect(correctionProblem(draft({ claim: 'other', hasPhoto: true }), undefined)).toBe(
      NEEDS_NOTE,
    );
    expect(correctionProblem(draft({ subject: 'product', claim: null }), undefined)).toBe(
      NEEDS_NOTE,
    );
    expect(
      correctionProblem(draft({ subject: 'product', claim: null, note: 'New recipe' }), undefined),
    ).toBeNull();
  });

  it('asks what it’s about and what was found first', () => {
    expect(correctionProblem(draft({ subject: null }), undefined)).toBe(
      'Pick what it’s about first.',
    );
    expect(correctionProblem(draft({ claim: null }), undefined)).toBe(
      'Pick what you found out first.',
    );
  });

  it('checks the link and the note', () => {
    expect(correctionProblem(draft({ link: 'not a link' }), stricter)).toBe(BAD_LINK);
    expect(correctionProblem(draft({ note: 'x'.repeat(2001) }), stricter)).toBe(
      'Keep the note to 2,000 characters.',
    );
  });
});
