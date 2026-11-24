import { describe, expect, it } from 'vitest';
import { judgeLabel, type DietChoice } from '../judge/judge-label';
import { expectExplained } from '../judge/testing';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { labelFingerprint } from './fingerprint';
import { rulesForProduct, validateRules, type Product, type SourceRule } from './rules';

const VEGETARIAN: DietChoice = { diet: 'vegetarian' };
const VEGAN: DietChoice = { diet: 'vegan' };
const JAIN_STANDARD: DietChoice = { diet: 'jain', preset: 'standard' };

const CRACKERS =
  'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, ' +
  'folic acid), vegetable oil (soybean, palm), cheese (milk, cultures, salt, enzymes), salt, ' +
  'whey, onion powder, natural flavors, paprika, yeast, annatto (color). Contains: Wheat, Milk.';

const crackers: Product = {
  barcode: '000111',
  productLine: 'brand-crackers',
  brand: 'brand',
  manufacturer: 'maker',
};

/** A rule with sensible defaults: brand scope, US, checked against today's crackers label. */
function rule(overrides: Partial<SourceRule> & Pick<SourceRule, 'id'>): SourceRule {
  return {
    scope: 'brand',
    scopeId: 'brand',
    market: 'US',
    ingredient: 'enzymes',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: crackers.barcode, fingerprint: labelFingerprint(CRACKERS) }],
    evidence: { kind: 'manufacturer_statement', date: '2026-03-12' },
    ...overrides,
  };
}

function judge(text: string, choice: DietChoice, rules: SourceRule[], product = crackers) {
  const productRules = rulesForProduct(rules, product, labelFingerprint(text));
  return expectExplained(judgeLabel(matchLabel(parseLabel(text)), choice, productRules));
}

describe('rulesForProduct', () => {
  it("keeps only rules in the product's scopes and market, most specific first", () => {
    const rules = [
      rule({ id: 'maker', scope: 'manufacturer', scopeId: 'maker' }),
      rule({ id: 'brand' }),
      rule({ id: 'line', scope: 'product_line', scopeId: 'brand-crackers' }),
      rule({ id: 'product', scope: 'product', scopeId: '000111' }),
      rule({ id: 'other brand', scopeId: 'someone else' }),
      rule({ id: 'canada', market: 'CA' }),
    ];
    const { rules: covering } = rulesForProduct(rules, crackers, labelFingerprint(CRACKERS));
    expect(covering.map((r) => r.id)).toEqual(['product', 'line', 'brand', 'maker']);
  });

  it('drops a rule once the label it was checked against has changed', () => {
    const changed = CRACKERS.replace('enzymes', 'enzymes, lard');
    const { rules, stale } = rulesForProduct(
      [rule({ id: 'r1' })],
      crackers,
      labelFingerprint(changed),
    );
    expect(rules).toEqual([]);
    expect(stale.map((r) => r.id)).toEqual(['r1']);
  });

  it("still applies a broader rule to a product it wasn't checked against", () => {
    const sibling: Product = { ...crackers, barcode: '000222' };
    const { rules, checked } = rulesForProduct(
      [rule({ id: 'r1' })],
      sibling,
      labelFingerprint('Salt'),
    );
    expect(rules.map((r) => r.id)).toEqual(['r1']);
    expect(checked).toEqual([]);
  });

  it('says which rules were checked against this very label', () => {
    const changed = CRACKERS.replace('enzymes', 'enzymes, lard');
    const both = [
      { product: crackers.barcode, fingerprint: labelFingerprint(CRACKERS) },
      { product: crackers.barcode, fingerprint: labelFingerprint(changed) },
    ];
    const rules = [
      rule({ id: 'today' }),
      rule({ id: 'sibling only', verifiedLabels: [{ product: '000222', fingerprint: 'x' }] }),
      rule({ id: 'both versions', verifiedLabels: both }),
    ];
    expect(rulesForProduct(rules, crackers, labelFingerprint(CRACKERS))).toMatchObject({
      stale: [],
      checked: ['today', 'both versions'],
    });
    // A rule checked against both versions of the label applies to either.
    const later = rulesForProduct(rules, crackers, labelFingerprint(changed));
    expect(later.stale.map((r) => r.id)).toEqual(['today']);
    expect(later.checked).toEqual(['both versions']);
  });
});

describe('judgeLabel with rules', () => {
  const cheeseEnzymes = rule({ id: 'enzymes in cheese', within: 'cheese' });

  it("matches the mockup: the cheese's enzymes are verified, the rest stays the same", () => {
    const vegetarian = judge(CRACKERS, VEGETARIAN, [cheeseEnzymes]);
    const cheese = vegetarian.ingredients.find((i) => i.text === 'cheese')!;
    expect(cheese.verdict).toBe('yes');
    const enzymes = cheese.children.find((c) => c.text === 'enzymes')!;
    expect(enzymes.matches[0]).toMatchObject({ verdict: 'yes', rules: ['enzymes in cheese'] });
    // What the mockup's "Microbial, per a verified rule for [Brand] crackers" is built from.
    expect(enzymes.reasons).toMatchObject([
      {
        kind: 'fits',
        rules: [
          {
            id: 'enzymes in cheese',
            scope: 'brand',
            scopeId: 'brand',
            within: 'cheese',
            comesFrom: [{ id: 'fermentation_additive' }],
            evidence: { kind: 'manufacturer_statement', date: '2026-03-12' },
          },
        ],
      },
    ]);
    // Whey and natural flavors still can't be confirmed.
    expect(vegetarian.verdict).toBe('cant_confirm');
    expect(judge(CRACKERS, JAIN_STANDARD, [cheeseEnzymes]).verdict).toBe('no');
  });

  it('applies a rule for one spot only there', () => {
    const result = judge('Enzymes, Cheese (Milk, Salt, Enzymes)', VEGETARIAN, [
      rule({ id: 'r1', within: 'cheese', verifiedLabels: [{ product: 'x', fingerprint: 'x' }] }),
    ]);
    expect(result.ingredients.map((i) => i.verdict)).toEqual(['cant_confirm', 'yes']);
  });

  it('lets the most specific rule win', () => {
    const text = 'Natural Flavors';
    const labels = [{ product: crackers.barcode, fingerprint: labelFingerprint(text) }];
    const brand = rule({
      id: 'brand',
      ingredient: 'natural_flavors',
      comesFrom: ['plant', 'slaughter'],
      verifiedLabels: labels,
    });
    const product = rule({
      id: 'product',
      scope: 'product',
      scopeId: crackers.barcode,
      ingredient: 'natural_flavors',
      comesFrom: ['plant'],
      verifiedLabels: labels,
    });
    expect(judge(text, VEGETARIAN, [brand, product]).verdict).toBe('yes');
    expect(judge(text, VEGETARIAN, [brand]).verdict).toBe('cant_confirm');
  });

  it("stays Can't confirm when equally specific rules disagree", () => {
    const text = 'Natural Flavors';
    const labels = [{ product: crackers.barcode, fingerprint: labelFingerprint(text) }];
    const rules = [
      rule({
        id: 'a',
        ingredient: 'natural_flavors',
        comesFrom: ['plant'],
        verifiedLabels: labels,
      }),
      rule({
        id: 'b',
        ingredient: 'natural_flavors',
        comesFrom: ['slaughter'],
        verifiedLabels: labels,
      }),
    ];
    const result = judge(text, VEGETARIAN, rules);
    expect(result.verdict).toBe('cant_confirm');
    expect(result.ingredients[0]!.matches[0]!.rules).toEqual(['a', 'b']);
  });

  it("goes back to Can't confirm when the recipe changes, and says which rule went stale", () => {
    const changed = CRACKERS.replace('salt, enzymes', 'salt, enzymes, cream');
    const result = judge(changed, VEGETARIAN, [cheeseEnzymes]);
    const cheese = result.ingredients.find((i) => i.text === 'cheese')!;
    expect(cheese.verdict).toBe('cant_confirm');
    expect(result.staleRules).toEqual(['enzymes in cheese']);
  });

  it('stops counting when the list differs only in a footnote mark, which the parser reads', () => {
    const checked = 'Natural Flavors, Salt. *Gelatin';
    const flavors = rule({
      id: 'flavors',
      scope: 'product',
      scopeId: crackers.barcode,
      ingredient: 'natural_flavors',
      comesFrom: ['plant'],
      verifiedLabels: [{ product: crackers.barcode, fingerprint: labelFingerprint(checked) }],
    });
    expect(judge(checked, VEGETARIAN, [flavors]).verdict).toBe('yes');

    // Without the mark the gelatin is an ingredient, not a footnote: a different label.
    const result = judge('Natural Flavors, Salt. Gelatin', VEGETARIAN, [flavors]);
    expect(result.staleRules).toEqual(['flavors']);
    expect(result.ingredients[0]!.matches[0]!.rules).toBeUndefined();
    // Spacing alone doesn't make it a different label.
    expect(judge('Natural Flavors,\nSalt.  *Gelatin ', VEGETARIAN, [flavors]).verdict).toBe('yes');
  });

  it("doesn't let a composite food's list overrule a rule about the food", () => {
    const text = 'Seasoning (Salt, Paprika)';
    const labels = [{ product: crackers.barcode, fingerprint: labelFingerprint(text) }];
    const seasoning = (id: string, comesFrom: string[]) =>
      rule({
        id,
        scope: 'product',
        scopeId: crackers.barcode,
        ingredient: 'seasoning',
        comesFrom,
        verifiedLabels: labels,
      });
    expect(judge(text, VEGETARIAN, []).verdict).toBe('yes');

    // The maker says this product's seasoning has meat in it, whatever its list says.
    const meat = judge(text, VEGETARIAN, [seasoning('meat', ['slaughter'])]);
    expect(meat.verdict).toBe('no');
    expect(meat.ingredients[0]).toMatchObject({ verdict: 'no', basis: 'sub_ingredients' });
    expect(meat.ingredients[0]!.reasons).toMatchObject([
      {
        kind: 'may_come_from',
        verdict: 'no',
        ingredient: { id: 'seasoning' },
        rules: [{ id: 'meat' }],
      },
    ]);
    const unsure = judge(text, VEGETARIAN, [seasoning('unsure', ['plant', 'slaughter'])]);
    expect(unsure.verdict).toBe('cant_confirm');

    // A rule that fits still leaves the list to judge.
    expect(judge(text, VEGETARIAN, [seasoning('plant', ['plant'])]).verdict).toBe('yes');
    const gelatin = 'Seasoning (Salt, Gelatin)';
    const gelatinRule = rule({
      id: 'plant',
      ingredient: 'seasoning',
      comesFrom: ['plant'],
      verifiedLabels: [{ product: crackers.barcode, fingerprint: labelFingerprint(gelatin) }],
    });
    expect(judge(gelatin, VEGETARIAN, [gelatinRule]).verdict).toBe('no');
  });

  describe('a rule checked against a different version of the label', () => {
    const before = 'Natural Flavors, Salt';
    const after = 'Natural Flavors, Sea Salt';
    const checkedOn = (...texts: string[]) =>
      texts.map((t) => ({ product: crackers.barcode, fingerprint: labelFingerprint(t) }));
    const flavors = (overrides: Partial<SourceRule> & Pick<SourceRule, 'id'>) =>
      rule({ ingredient: 'natural_flavors', comesFrom: ['plant'], ...overrides });
    const product = flavors({
      id: 'product',
      scope: 'product',
      scopeId: crackers.barcode,
      verifiedLabels: checkedOn(before),
    });
    const sibling = [{ product: '000222', fingerprint: 'x' }];
    const brand = flavors({ id: 'brand', verifiedLabels: sibling });
    const flavorsIn = (result: ReturnType<typeof judge>) => result.ingredients[0]!.matches[0]!;

    it("doesn't let a broader rule take over, so it goes back to Can't confirm", () => {
      expect(judge(before, VEGAN, [product, brand]).verdict).toBe('yes');
      const result = judge(after, VEGAN, [product, brand]);
      expect(result.verdict).toBe('cant_confirm');
      expect(flavorsIn(result).rules).toBeUndefined();
      expect(flavorsIn(result).staleRules).toEqual(['product']);
      expect(result.ingredients[0]!.reasons).toMatchObject([
        { kind: 'may_come_from', staleRules: [{ id: 'product', scope: 'product' }] },
      ]);
      expect(result.staleRules).toEqual(['product']);
      // With no rule for this product, the brand rule still covers it.
      expect(judge(after, VEGAN, [brand]).verdict).toBe('yes');
    });

    it('lets a broader rule checked against this very label take over', () => {
      const checked = flavors({ id: 'brand', verifiedLabels: checkedOn(after) });
      const result = judge(after, VEGAN, [product, checked]);
      expect(result.verdict).toBe('yes');
      expect(flavorsIn(result)).toMatchObject({ rules: ['brand'], staleRules: ['product'] });
    });

    it('holds only its own spot', () => {
      const text = 'Enzymes, Cheese (Milk, Salt, Enzymes)';
      const cheese = rule({
        id: 'cheese',
        scope: 'product',
        scopeId: crackers.barcode,
        within: 'cheese',
        verifiedLabels: checkedOn('Enzymes, Cheese (Milk, Enzymes)'),
      });
      const everywhere = rule({ id: 'brand', verifiedLabels: sibling });
      const result = judge(text, VEGETARIAN, [cheese, everywhere]);
      const [enzymes, inCheese] = [result.ingredients[0]!, result.ingredients[1]!.children[2]!];
      expect(enzymes).toMatchObject({ verdict: 'yes', matches: [{ rules: ['brand'] }] });
      expect(inCheese).toMatchObject({
        verdict: 'cant_confirm',
        matches: [{ staleRules: ['cheese'] }],
      });
      expect(inCheese.matches[0]!.rules).toBeUndefined();
    });

    it('never holds back a more specific rule', () => {
      const staleBrand = flavors({
        id: 'brand',
        comesFrom: ['slaughter'],
        verifiedLabels: checkedOn(before),
      });
      const line = flavors({
        id: 'line',
        scope: 'product_line',
        scopeId: 'brand-crackers',
        verifiedLabels: sibling,
      });
      const result = judge(after, VEGAN, [staleBrand, line]);
      expect(result.verdict).toBe('yes');
      expect(flavorsIn(result)).toEqual(expect.objectContaining({ rules: ['line'] }));
      expect(flavorsIn(result).staleRules).toBeUndefined();
    });

    it('holds back an equally specific rule unless it was checked against this label', () => {
      const staleBrand = flavors({ id: 'stale', verifiedLabels: checkedOn(before) });
      const unchecked = flavors({ id: 'unchecked', verifiedLabels: sibling });
      expect(judge(after, VEGAN, [staleBrand, unchecked]).verdict).toBe('cant_confirm');
      const checked = flavors({ id: 'checked', verifiedLabels: checkedOn(after) });
      const result = judge(after, VEGAN, [staleBrand, unchecked, checked]);
      expect(result.verdict).toBe('yes');
      expect(flavorsIn(result).rules).toEqual(['checked']);
    });

    it("leaves a composite food's full list to settle it, as with no rule", () => {
      const meat = rule({
        id: 'meat',
        scope: 'product',
        scopeId: crackers.barcode,
        ingredient: 'seasoning',
        comesFrom: ['slaughter'],
        verifiedLabels: checkedOn('Seasoning (Salt, Paprika)'),
      });
      expect(judge('Seasoning (Salt, Paprika)', VEGETARIAN, [meat]).verdict).toBe('no');
      const result = judge('Seasoning (Salt, Paprika, Garlic)', VEGETARIAN, [meat]);
      expect(result.verdict).toBe('yes');
      expect(result.ingredients[0]!.matches[0]!.staleRules).toEqual(['meat']);
    });
  });

  describe('a qualifier printed on the label', () => {
    const any = [{ product: 'x', fingerprint: 'x' }];
    const forIngredient = (ingredient: string, id: string, comesFrom: string[]) =>
      rule({ id, ingredient, comesFrom, verifiedLabels: any });

    it('still counts: a rule keeps only the sources the label allows', () => {
      // "Vegetable" leaves plant or synthetic; the rule says synthetic or slaughter.
      const glycerin = forIngredient('glycerin', 'r1', ['synthetic', 'slaughter']);
      const result = judge('Vegetable Glycerin', VEGAN, [glycerin]);
      expect(result.verdict).toBe('yes');
      expect(result.ingredients[0]!.matches[0]).toMatchObject({
        mayComeFrom: ['synthetic'],
        rules: ['r1'],
        labelQualifiers: ['Vegetable'],
      });
      expect(result.ingredients[0]!.matches[0]!.ruleDisagrees).toBeUndefined();
      expect(judge('Glycerin', VEGAN, [glycerin]).verdict).toBe('cant_confirm');
    });

    it('changes nothing when the rule is within what the label allows', () => {
      const lecithin = forIngredient('lecithin', 'r1', ['plant']);
      const result = judge('Soy Lecithin', VEGAN, [lecithin]);
      expect(result.verdict).toBe('yes');
      expect(result.ingredients[0]!.matches[0]).toMatchObject({
        mayComeFrom: ['plant'],
        rules: ['r1'],
      });
      expect(result.ingredients[0]!.matches[0]!.labelQualifiers).toBeUndefined();
    });

    it("keeps both when they disagree, so it's never a Yes it wouldn't be for both", () => {
      // "Animal lecithin" is egg lecithin; a rule says plant.
      const lecithin = forIngredient('lecithin', 'plant', ['plant']);
      const result = judge('Animal Lecithin', VEGAN, [lecithin]);
      expect(result.verdict).toBe('cant_confirm');
      expect(result.ingredients[0]!.matches[0]).toMatchObject({
        mayComeFrom: ['plant', 'egg'],
        labelQualifiers: ['Animal'],
        ruleDisagrees: true,
      });
      expect(result.ingredients[0]!.reasons).toMatchObject([
        {
          kind: 'may_come_from',
          rules: [{ id: 'plant' }],
          labelQualifiers: ['Animal'],
          ruleDisagrees: true,
        },
      ]);
      // The allergen statement doesn't settle it either, whichever of them names the egg.
      const contains = judge('Animal Lecithin. Contains: Soy.', VEGAN, [lecithin]);
      expect(contains.verdict).toBe('cant_confirm');
      expect(contains.ingredients[0]!.matches[0]!.ruledOut).toEqual([]);
      const egg = forIngredient('lecithin', 'egg', ['egg']);
      const soy = judge('Soy Lecithin. Contains: Soy.', VEGAN, [egg]);
      expect(soy.verdict).toBe('cant_confirm');
      expect(soy.ingredients[0]!.matches[0]).toMatchObject({ ruleDisagrees: true, ruledOut: [] });
      // With no conflict, the allergen statement still rules egg out.
      expect(judge('Lecithin. Contains: Soy.', VEGAN, []).verdict).toBe('yes');
    });

    it('is No when the diet excludes both', () => {
      const enzymes = forIngredient('enzymes', 'dairy', ['dairy']);
      expect(judge('Enzymes (animal)', VEGAN, [enzymes]).verdict).toBe('no');
      expect(judge('Enzymes (animal)', VEGETARIAN, [enzymes]).verdict).toBe('cant_confirm');
    });

    it('disagrees with equally specific rules if it disagrees with any of them', () => {
      const plant = forIngredient('glycerin', 'plant', ['plant', 'synthetic']);
      const slaughter = forIngredient('glycerin', 'slaughter', ['slaughter']);
      const result = judge('Vegetable Glycerin', VEGAN, [plant, slaughter]);
      expect(result.verdict).toBe('cant_confirm');
      // All their sources are the rules' own, and the label's words still show.
      expect(result.ingredients[0]!.matches[0]).toMatchObject({
        mayComeFrom: ['plant', 'synthetic', 'slaughter'],
        labelQualifiers: ['Vegetable'],
        ruleDisagrees: true,
      });
    });
  });

  it("lets the shopper's own override win over a rule", () => {
    const flavors = rule({
      id: 'r1',
      ingredient: 'natural_flavors',
      comesFrom: ['plant'],
      verifiedLabels: [{ product: 'x', fingerprint: 'x' }],
    });
    const choice = { diet: 'vegetarian', ingredients: { natural_flavors: 'avoid' as const } };
    expect(judge('Natural Flavors', choice, [flavors]).verdict).toBe('no');
  });
});

describe('validateRules', () => {
  it('accepts valid rules', () => {
    expect(validateRules([rule({ id: 'r1' }), rule({ id: 'r2', within: 'cheese' })])).toEqual([]);
  });

  it('catches unknown ingredients, categories and evidence', () => {
    expect(
      validateRules([
        rule({
          id: 'r1',
          ingredient: 'enzymez',
          comesFrom: ['plnt'],
          evidence: { kind: 'rumor' as never, date: '2026-01-01' },
        }),
      ]),
    ).toEqual([
      'rule r1: unknown ingredient "enzymez"',
      'rule r1: unknown category "plnt"',
      'rule r1: unknown evidence "rumor"',
    ]);
  });

  it("needs a label it was checked against, including a product rule's own", () => {
    expect(
      validateRules([
        rule({ id: 'r1', verifiedLabels: [] }),
        rule({ id: 'r2', scope: 'product', scopeId: '999', comesFrom: ['plant'] }),
      ]),
    ).toEqual([
      "rule r1: wasn't checked against any label",
      "rule r2: wasn't checked against its own product's label",
    ]);
  });

  it('catches an evidence date that isn’t a date, and a label with no barcode or fingerprint', () => {
    expect(
      validateRules([
        rule({ id: 'r1', evidence: { kind: 'certification', date: '2026-13-01' } }),
        rule({ id: 'r2', evidence: { kind: 'certification', date: undefined as never } }),
        rule({ id: 'r3', verifiedLabels: [{ product: '000111', fingerprint: '' }] }),
        rule({ id: 'r4', evidence: { kind: 'certification', date: '2025-02-29' } }),
        rule({ id: 'r5', evidence: { kind: 'certification', date: '2024-02-29' } }),
      ]),
    ).toEqual([
      'rule r1: evidence date "2026-13-01" isn\'t a date',
      'rule r2: evidence date "undefined" isn\'t a date',
      'rule r3: a label it was checked against has no barcode or fingerprint',
      'rule r4: evidence date "2025-02-29" isn\'t a date',
    ]);
  });

  it('catches duplicate ids, empty facts, and rules that disagree', () => {
    expect(
      validateRules([
        rule({ id: 'r1' }),
        rule({ id: 'r1', comesFrom: ['slaughter'] }),
        rule({ id: 'r3', ingredient: 'whey', comesFrom: [] }),
      ]),
    ).toEqual([
      'duplicate rule id "r1"',
      'rules r1 and r1 disagree about enzymes',
      'rule r3: says nothing about where it comes from',
    ]);
  });
});
