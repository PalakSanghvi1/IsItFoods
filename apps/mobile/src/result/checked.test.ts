/**
 * Verified facts on the result (build plan step 4.8b): a product's rules settle what they can,
 * only for the list text they were checked against, and the result says what we checked.
 */
import { knowledgeBase as kb, labelFingerprint, type SourceRule } from '@isitfoods/engine';
import { describe, expect, it } from 'vitest';

import {
  defaultPreferences,
  setDietEnabled,
  setOverride,
  type Preferences,
} from '../diets/preferences';
import type { LookupProduct } from '../scan/lookup';
import { checkLabel, labelVerdicts, ruleProduct, type ProductFacts } from '../scan/product';
import {
  allowedByOverride,
  attentionCount,
  checkedSentence,
  CHECKED_BY_US,
  emailDraft,
  entryChecks,
  headline,
  highlightLabel,
  itemReason,
  itemRules,
  monthYear,
  settleSteps,
  STALE_CHECK,
  whyItems,
} from './explain';

const BARCODE = '00012345678905';
const LIST = 'Carbonated water, caramel color, natural flavors, citric acid.';
const CHEESY = 'Wheat flour, cheese (milk, salt, enzymes), salt.';
/** Another product in the brand, which a brand rule was checked against. */
const SIBLING = { product: '00011111111116', fingerprint: 'sibling' };

function rule(overrides: Partial<SourceRule> = {}): SourceRule {
  return {
    id: 'r1',
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'natural_flavors',
    comesFrom: ['plant'],
    verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(LIST) }],
    evidence: { kind: 'manufacturer_statement', date: '2026-03-12' },
    ...overrides,
  };
}

const product: LookupProduct = {
  name: 'Test cola',
  brand: '[Brand]',
  size: null,
  claims: [],
  brandId: 'brand-1',
  productLineId: null,
  manufacturerId: 'maker-1',
};

function facts(rules: SourceRule[], barcode = BARCODE): ProductFacts {
  return { rules, product: ruleProduct(barcode, product) };
}

function only(diet: string): Preferences {
  return setDietEnabled(defaultPreferences(kb), diet, true);
}

/** The one checked diet's verdict and Why list for a list. */
function result(text: string, prefs: Preferences, productFacts?: ProductFacts) {
  const { judgements, stale } = checkLabel(text, prefs, kb, productFacts);
  const judgement = judgements[0]!;
  const items = whyItems(judgement.verdict, stale);
  return { judgement, verdict: judgement.verdict.verdict, items, stale };
}

describe('ruleProduct', () => {
  it('places a looked-up product for rules by its barcode and ids, in the US', () => {
    expect(ruleProduct(BARCODE, product)).toEqual({
      barcode: BARCODE,
      brand: 'brand-1',
      manufacturer: 'maker-1',
      market: 'US',
    });
    expect(ruleProduct(BARCODE, null)).toEqual({ barcode: BARCODE, market: 'US' });
  });
});

describe('judging with verified rules', () => {
  it('settles a Can’t confirm when the rule was checked against this very list', () => {
    expect(result(LIST, only('vegetarian')).verdict).toBe('cant_confirm');
    const settled = result(LIST, only('vegetarian'), facts([rule()]));
    expect(settled.verdict).toBe('yes');
    expect(labelVerdicts(LIST, only('vegan'), kb, facts([rule()]))[0]!.verdict).toBe('yes');
  });

  it('ignores rules without a product, as for the sample or a list with no barcode', () => {
    expect(result(LIST, only('vegetarian')).verdict).toBe('cant_confirm');
  });

  it('ignores a rule for another product', () => {
    const other = '00098765432109';
    expect(result(LIST, only('vegetarian'), facts([rule()], other)).verdict).toBe('cant_confirm');
  });

  it('counts the fingerprint of the text being judged, so a changed list loses the rule', () => {
    const changed = 'Carbonated water, caramel color, natural flavors, citric acid, caffeine.';
    const { verdict, stale, items } = result(changed, only('vegetarian'), facts([rule()]));
    expect(verdict).toBe('cant_confirm');
    expect(stale.map((r) => r.id)).toEqual(['r1']);
    const flavors = items.find((i) => i.name === 'Natural flavors')!;
    expect(flavors.stale).toBe(true);
    expect(itemReason(flavors)).toContain(STALE_CHECK);
  });

  it('stops applying when case or punctuation differ, which the parser can read', () => {
    const shouted = 'CARBONATED WATER, CARAMEL COLOR, NATURAL FLAVORS, CITRIC ACID';
    const { verdict, stale } = result(shouted, only('vegetarian'), facts([rule()]));
    expect(verdict).toBe('cant_confirm');
    expect(stale.map((r) => r.id)).toEqual(['r1']);
  });

  it('still applies when only spacing differs, which the fingerprint ignores', () => {
    const spaced = '\nCarbonated water,  caramel color,\nnatural flavors, citric acid. ';
    expect(result(spaced, only('vegetarian'), facts([rule()])).verdict).toBe('yes');
  });

  it('applies a brand rule through the brand id the lookup returned', () => {
    const brandRule = rule({ scope: 'brand', scopeId: 'brand-1', verifiedLabels: [SIBLING] });
    expect(result(LIST, only('vegetarian'), facts([brandRule])).verdict).toBe('yes');
    const unknownBrand = { rules: [brandRule], product: ruleProduct(BARCODE, null) };
    expect(result(LIST, only('vegetarian'), unknownBrand).verdict).toBe('cant_confirm');
  });
});

describe('what the result says about a checked fact', () => {
  it('lists an ingredient a rule settled, last, as checked by us, without counting it', () => {
    const { verdict, items, judgement } = result(LIST, only('vegetarian'), facts([rule()]));
    expect(items).toHaveLength(1);
    const flavors = items[0]!;
    expect(flavors).toMatchObject({ name: 'Natural flavors', verdict: 'yes' });
    expect(allowedByOverride(flavors)).toBe(false);
    expect(itemRules(flavors).map((r) => r.id)).toEqual(['r1']);
    expect(itemReason(flavors)).toBe(
      'Checked by us for this product: comes from other plants. Evidence: a statement from the maker, Mar 2026.',
    );
    expect(attentionCount(verdict, items)).toBeNull();
    // The Yes summary mentions overrides only, not checked facts.
    expect(headline(verdict, items, judgement.diet).summary).toBe(
      'Every ingredient fits your settings.',
    );
  });

  it('marks the settled ingredient in the list as checked by us', () => {
    const { judgement } = result(LIST, only('vegetarian'), facts([rule()]));
    const segments = highlightLabel(LIST, judgement.verdict);
    expect(segments.filter((s) => s.mark)).toEqual([{ text: 'natural flavors', mark: 'verified' }]);
    expect(CHECKED_BY_US).toBe('Checked by us');
  });

  it('keeps the override as the reason when the shopper allowed it themselves', () => {
    let prefs = only('vegetarian');
    prefs = setOverride(prefs, 'natural_flavors', 'allow');
    const { verdict, items, judgement } = result(LIST, prefs, facts([rule()]));
    expect(allowedByOverride(items[0]!)).toBe(true);
    expect(itemReason(items[0]!)).toBe('Allowed by your override.');
    expect(headline(verdict, items, judgement.diet).summary).toContain(
      'Your override allowed natural flavors.',
    );
  });

  it('says a rule with several sources could come from them, and still counts the doubt', () => {
    const both = rule({ comesFrom: ['plant', 'dairy'] });
    const { verdict, items } = result(LIST, only('vegan'), facts([both]));
    expect(verdict).toBe('cant_confirm');
    expect(itemReason(items[0]!)).toBe(
      'Checked by us for this product: could come from other plants or milk & dairy. Evidence: a statement from the maker, Mar 2026.',
    );
    expect(attentionCount(verdict, items)).toBe('1 thing to check');
  });

  it('says the maker uses them all, which is a No with nothing left to ask', () => {
    const mix = rule({ comesFrom: ['slaughter', 'plant'], usesAll: true });
    const { verdict, items, judgement } = result(LIST, only('vegetarian'), facts([mix]));
    expect(verdict).toBe('no');
    expect(itemReason(items[0]!)).toBe(
      'Checked by us for this product: the maker uses both meat, fish & slaughter by-products and other plants, and doesn’t say which is in this product. Evidence: a statement from the maker, Mar 2026.',
    );
    expect(headline(verdict, items, judgement.diet).summary).toBe('Contains natural flavors.');
    expect(attentionCount(verdict, items)).toBeNull();
    expect(settleSteps(items)).toEqual([]);
    expect(emailDraft('Test cola', judgement.diet, items)).toBeNull();
  });

  it('names each of three or more it uses', () => {
    const mix = rule({ comesFrom: ['slaughter', 'plant', 'dairy'], usesAll: true });
    const { items } = result(LIST, only('vegetarian'), facts([mix]));
    expect(itemReason(items[0]!)).toContain(
      'the maker uses meat, fish & slaughter by-products; other plants; and milk & dairy, and doesn’t say which is in this product.',
    );
  });

  it('adds what the label says when that settles which it is', () => {
    const list = 'Milk, salt, enzymes (microbial).';
    const mix = rule({
      ingredient: 'enzymes',
      comesFrom: ['slaughter', 'fermentation_additive'],
      usesAll: true,
      verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(list) }],
    });
    const { verdict, items } = result(list, only('vegetarian'), facts([mix]));
    expect(verdict).toBe('yes');
    expect(itemReason(items.find((i) => /enzymes/i.test(i.name))!)).toMatch(
      /This label says “microbial”\.$/,
    );
  });

  it('gives the checked fact as the reason for a No it causes', () => {
    const meat = rule({
      comesFrom: ['slaughter'],
      evidence: { kind: 'certification', date: '2025-07-01' },
    });
    const { verdict, items } = result(LIST, only('vegetarian'), facts([meat]));
    expect(verdict).toBe('no');
    expect(itemReason(items[0]!)).toBe(
      'Checked by us for this product: comes from meat, fish & slaughter by-products. Evidence: a certification, Jul 2025.',
    );
  });

  it('says where a rule limited to one spot applies, as printed', () => {
    const enzymes = rule({
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom: ['fermentation_additive'],
      verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(CHEESY) }],
    });
    const { items } = result(CHEESY, only('vegetarian'), facts([enzymes]));
    const item = items.find((i) => i.name === 'Enzymes')!;
    expect(item).toMatchObject({ partOf: 'cheese', verdict: 'yes' });
    expect(itemReason(item)).toMatch(/^Checked by us for this product, in the cheese: /);
  });

  it('names the ingredient the rule is limited to, not just the one right around it', () => {
    const nested = 'Wheat flour, cheese (milk, cultures (enzymes)), salt.';
    const enzymes = rule({
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom: ['fermentation_additive'],
      verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(nested) }],
    });
    const { items } = result(nested, only('vegetarian'), facts([enzymes]));
    const item = items.find((i) => i.name === 'Enzymes')!;
    expect(item.partOf).toBe('cultures');
    expect(itemReason(item)).toMatch(/^Checked by us for this product, in the cheese: /);
  });

  it('lists a checked fact that settled an option in an "and/or" group', () => {
    const options = 'Water, sunflower oil and/or natural flavors.';
    const checked = rule({
      verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(options) }],
    });
    expect(result(options, only('vegetarian')).verdict).toBe('cant_confirm');
    const { verdict, items } = result(options, only('vegetarian'), facts([checked]));
    expect(verdict).toBe('yes');
    expect(items).toHaveLength(1);
    expect(items[0]!.verdict).toBe('yes');
    expect(itemRules(items[0]!).map((r) => r.id)).toEqual(['r1']);
  });
});

describe('checkedSentence', () => {
  const ref = (overrides: Partial<SourceRule> = {}) => {
    const { judgement } = result(LIST, only('vegetarian'), facts([rule(overrides)]));
    return whyItems(judgement.verdict).flatMap(itemRules)[0]!;
  };

  it('names who the rule covers', () => {
    expect(checkedSentence(ref())).toMatch(/^Checked by us for this product: /);
    const brand = ref({ scope: 'brand', scopeId: 'brand-1', verifiedLabels: [SIBLING] });
    expect(checkedSentence(brand)).toMatch(/^Checked by us for this brand: /);
    const maker = ref({ scope: 'manufacturer', scopeId: 'maker-1', verifiedLabels: [SIBLING] });
    expect(checkedSentence(maker)).toMatch(/^Checked by us for this maker: /);
  });

  it('names the ingredient a rule is limited to', () => {
    expect(checkedSentence(ref(), 'Cheese')).toMatch(
      /^Checked by us for this product, in the cheese: /,
    );
  });

  it('names each kind of evidence, and its month', () => {
    const say = (kind: SourceRule['evidence']['kind']) =>
      checkedSentence(ref({ evidence: { kind, date: '2026-11-02' } })).replace(/^.*Evidence: /, '');
    expect(say('manufacturer_statement')).toBe('a statement from the maker, Nov 2026.');
    expect(say('certification')).toBe('a certification, Nov 2026.');
    expect(say('label_qualifier')).toBe('wording printed on the label, Nov 2026.');
    expect(say('community_report')).toBe('reports from shoppers, Nov 2026.');
  });

  it('reads a date as its month and year, and leaves out one it can’t read', () => {
    expect(monthYear('2026-03-12')).toBe('Mar 2026');
    expect(monthYear('2026-12')).toBe('Dec 2026');
    expect(monthYear('2026-13-01')).toBeNull();
    expect(monthYear('March 2026')).toBeNull();
  });
});

describe('entryChecks', () => {
  const enzymes = rule({
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(CHEESY) }],
  });

  it('finds the rules that settled an entry anywhere in the list, with the spot’s name', () => {
    const { judgements } = checkLabel(CHEESY, only('vegetarian'), kb, facts([enzymes]));
    const checks = entryChecks('enzymes', judgements, [enzymes], kb);
    expect(checks).toHaveLength(1);
    expect(checks[0]!.withinName).toBe('Cheese');
    expect(checkedSentence(checks[0]!.rule, checks[0]!.withinName)).toBe(
      'Checked by us for this product, in the cheese: comes from purified additives made by fermentation. Evidence: a statement from the maker, Mar 2026.',
    );
    expect(entryChecks('cheese', judgements, [enzymes], kb)).toEqual([]);
  });

  it('says the maker uses them all, as the result does', () => {
    const mix: SourceRule = {
      ...enzymes,
      comesFrom: ['slaughter', 'fermentation_additive'],
      usesAll: true,
    };
    const { judgements } = checkLabel(CHEESY, only('vegetarian'), kb, facts([mix]));
    const [check] = entryChecks('enzymes', judgements, [mix], kb);
    expect(checkedSentence(check!.rule, check!.withinName)).toContain('the maker uses both');
  });

  it('finds nothing once the list has changed', () => {
    const changed = 'Wheat flour, cheese (milk, salt, enzymes), salt, sugar.';
    const { judgements, stale } = checkLabel(changed, only('vegetarian'), kb, facts([enzymes]));
    expect(entryChecks('enzymes', judgements, [enzymes], kb)).toEqual([]);
    expect(stale.map((r) => r.ingredient)).toEqual(['enzymes']);
  });
});
