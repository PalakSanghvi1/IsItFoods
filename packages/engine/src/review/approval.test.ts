import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { labelFingerprint } from '../rules/fingerprint';
import { validateRules, type SourceRule } from '../rules/rules';
import {
  approvalKey,
  checkApproval,
  type ApprovalCheck,
  type ApprovalContext,
  type ApprovalEvidence,
  type ApprovalRule,
} from './approval';
import { labelPlaces } from './places';

// The mockup's crackers.
const CRACKERS =
  'Enriched wheat flour (wheat flour, niacin, reduced iron, thiamine mononitrate, riboflavin, ' +
  'folic acid), vegetable oil (soybean, palm), cheese (milk, cultures, salt, enzymes), salt, ' +
  'whey, onion powder, natural flavors, paprika, yeast, annatto (color). Contains: Wheat, Milk.';
const TWO_CHEESES =
  'Cheddar cheese (milk, cultures, salt, enzymes), romano cheese (milk, cultures, salt, enzymes).';
const BARCODE = '00012345678905';

function context(overrides: Partial<ApprovalContext> & { text?: string } = {}): ApprovalContext {
  const { text = CRACKERS, ...rest } = overrides;
  const label = matchLabel(parseLabel(text), knowledgeBase);
  return {
    product: { barcode: BARCODE, brand: 'brand-1' },
    list: { text, fingerprint: labelFingerprint(text) },
    label,
    places: labelPlaces(label, knowledgeBase),
    rules: [],
    kb: knowledgeBase,
    today: '2026-11-24',
    listChanged: false,
    existing: null,
    ...rest,
  };
}

const EMAIL: ApprovalEvidence = {
  kind: 'manufacturer_statement',
  date: '2026-10-20',
  photo: true,
  link: false,
  note: false,
  own: null,
};
const NOTE: ApprovalEvidence = { ...EMAIL, kind: 'community_report', photo: false, note: true };

const PHOTO = { id: 'e1', file_path: 'a/b.jpg', link: null, note: null };

const CHEESE_ENZYMES: ApprovalRule = {
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['fermentation_additive'],
};
const MEAT_FLAVOR: ApprovalRule = {
  ingredient: 'natural_flavors',
  within: null,
  comesFrom: ['slaughter'],
};

function activeRule(overrides: Partial<SourceRule> = {}): SourceRule {
  return {
    id: '30000000-0000-0000-0000-000000000001',
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['slaughter'],
    verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(CRACKERS) }],
    evidence: { kind: 'manufacturer_statement', date: '2026-01-01' },
    ...overrides,
  };
}

const effect = (check: ApprovalCheck, preset: string) => {
  const found = check.effects.find((e) => `${e.diet}/${e.preset}` === preset);
  return found && [found.before, found.after];
};

describe('checkApproval', () => {
  it('passes the mockup’s rule, with its direction and what it changes from the engine', () => {
    const check = checkApproval([CHEESE_ENZYMES], EMAIL, context());
    expect(check.problems).toEqual([]);
    expect(check.rules).toHaveLength(1);
    expect(check.rules[0]).toMatchObject({
      rule: CHEESE_ENZYMES,
      direction: expect.stringMatching(/safer|mixed/),
      related: [],
    });
    expect(check.needsConfirmedEvidence).toBe(true);
    expect(check.effects.length).toBe(
      knowledgeBase.diets.reduce((n, d) => n + d.presets.length, 0),
    );
  });

  it('says in one statement what the rule says, rules out, and where it counts', () => {
    const { statement } = checkApproval([CHEESE_ENZYMES], EMAIL, context()).rules[0]!;
    expect(statement).toMatch(/^The enzymes in the cheese come only from /);
    expect(statement).toContain('Not from meat, fish & slaughter by-products');
    expect(statement).toContain('On the list: “enzymes” in “cheese”.');
  });

  it('names every place a rule reaches, so a rule for one cheese’s enzymes shows both', () => {
    const rule = { ...CHEESE_ENZYMES, within: null };
    const { statement } = checkApproval([rule], EMAIL, context({ text: TWO_CHEESES })).rules[0]!;
    expect(statement).toContain('“enzymes” in “Cheddar cheese”');
    expect(statement).toContain('“enzymes” in “romano cheese”');
  });

  it('says that nothing else is in a mixture, or that the rest doesn’t matter', () => {
    const plants = { ...MEAT_FLAVOR, comesFrom: ['plant'] };
    expect(checkApproval([plants], EMAIL, context()).rules[0]!.statement).toMatch(
      /^The natural flavors come from nothing but other plants\. None of it is from /,
    );
    expect(checkApproval([MEAT_FLAVOR], EMAIL, context()).rules[0]!.statement).toMatch(
      /^The natural flavors include meat, fish & slaughter by-products, whatever else is in there\./,
    );
  });

  it('shows the verdicts with all the rules together', () => {
    const text = 'Enzymes, glycerin.';
    const rules = [
      { ingredient: 'enzymes', within: null, comesFrom: ['plant'] },
      { ingredient: 'glycerin', within: null, comesFrom: ['plant'] },
    ];
    const both = checkApproval(rules, EMAIL, context({ text }));
    expect(both.problems).toEqual([]);
    expect(effect(both, 'vegetarian/default')).toEqual(['cant_confirm', 'yes']);
    const one = checkApproval([rules[0]!], EMAIL, context({ text }));
    expect(effect(one, 'vegetarian/default')).toEqual(['cant_confirm', 'cant_confirm']);
  });

  it.each<[string, ApprovalRule, RegExp]>([
    ['nothing to come from', { ...CHEESE_ENZYMES, comesFrom: [] }, /^Pick where/],
    ['a place it can’t come from', { ...CHEESE_ENZYMES, comesFrom: ['dairy'] }, /^Pick where/],
    [
      'every place it can come from',
      {
        ...CHEESE_ENZYMES,
        comesFrom: knowledgeBase.ingredients.find((i) => i.id === 'enzymes')!.mayComeFrom!,
      },
      /says? nothing/,
    ],
    [
      'an ingredient that isn’t on the list',
      { ingredient: 'glycerin', within: null, comesFrom: ['plant'] },
      /^There’s no glycerin on this product’s list/,
    ],
    [
      'an ingredient that isn’t where it says',
      { ...CHEESE_ENZYMES, ingredient: 'whey', comesFrom: ['fermentation_additive'] },
      /^There’s no whey in the cheese on/,
    ],
    ['an ingredient we don’t have', { ...CHEESE_ENZYMES, ingredient: 'gold' }, /isn’t in our/],
    ['inside one we don’t have', { ...CHEESE_ENZYMES, within: 'gold' }, /isn’t in our/],
  ])('refuses a rule with %s', (_, rule, problem) => {
    const { problems, effects } = checkApproval([rule], EMAIL, context());
    expect(
      problems.some((p) => problem.test(p)),
      problems.join('\n'),
    ).toBe(true);
    expect(effects).toEqual([]);
  });

  it('counts a place named twice once, in the database’s order', () => {
    const rule = { ...CHEESE_ENZYMES, comesFrom: ['plant', 'fermentation_additive', 'plant'] };
    const check = checkApproval([rule], EMAIL, context());
    expect(check.problems).toEqual([]);
    expect(check.rules[0]!.rule.comesFrom).toEqual(['fermentation_additive', 'plant']);
  });

  it('refuses no rule, too many, or two for one spot', () => {
    expect(checkApproval([], EMAIL, context()).problems).toContain('There’s no rule to approve.');
    expect(
      checkApproval([CHEESE_ENZYMES, { ...CHEESE_ENZYMES, comesFrom: ['plant'] }], EMAIL, context())
        .problems,
    ).toContain('There’s already an active rule for the enzymes in the cheese. Retire it first.');
    const many = Array.from({ length: 11 }, () => CHEESE_ENZYMES);
    expect(checkApproval(many, EMAIL, context()).problems).toContain(
      'Approve at most 10 rules at once.',
    );
  });

  it('refuses a rule for a spot that has one, whether they agree or not', () => {
    for (const comesFrom of [['slaughter'], ['fermentation_additive']]) {
      const check = checkApproval([CHEESE_ENZYMES], EMAIL, {
        ...context(),
        rules: [activeRule({ comesFrom })],
      });
      expect(check.problems).toContain(
        'There’s already an active rule for the enzymes in the cheese. Retire it first.',
      );
    }
  });

  it('shows a broader rule it takes over from, and leaves it to the owner', () => {
    const brand = activeRule({
      scope: 'brand',
      scopeId: 'brand-1',
      within: undefined,
      verifiedLabels: [{ product: '00098765432109', fingerprint: 'x' }],
    });
    const check = checkApproval([CHEESE_ENZYMES], EMAIL, { ...context(), rules: [brand] });
    expect(check.problems).toEqual([]);
    expect(check.rules[0]!.related).toEqual([
      { kind: 'overrides', ruleId: brand.id, text: expect.stringContaining('this brand') },
    ]);
  });

  it('refuses a rule the label’s own words contradict', () => {
    const check = checkApproval(
      [{ ingredient: 'glycerin', within: null, comesFrom: ['synthetic'] }],
      EMAIL,
      context({ text: 'Sugar, animal glycerin.' }),
    );
    expect(check.problems).toContain(
      'The label’s own words for the glycerin say otherwise, so both would count.',
    );
  });

  it('needs more than a shopper’s word for a verdict to get less strict', () => {
    const word = /needs more than a shopper’s word/;
    const problems = (evidence: ApprovalEvidence, rule = CHEESE_ENZYMES) =>
      checkApproval([rule], evidence, context()).problems.filter((p) => word.test(p));
    expect(problems(NOTE)).toHaveLength(1);
    expect(problems({ ...NOTE, kind: 'manufacturer_statement' })).toHaveLength(1);
    expect(problems({ ...EMAIL, kind: 'community_report' })).toHaveLength(1);
    expect(problems(EMAIL)).toEqual([]);
    expect(problems({ ...EMAIL, photo: false, link: true })).toEqual([]);
    const own = { link: '', note: 'Their site says so.' };
    expect(problems({ ...NOTE, own, kind: 'manufacturer_statement' })).toEqual([]);
    expect(problems({ ...NOTE, own })).toHaveLength(1);
  });

  it('takes a shopper’s word for one that can only be stricter, but not no evidence at all', () => {
    const check = checkApproval([MEAT_FLAVOR], NOTE, context());
    expect(check.problems).toEqual([]);
    expect(check.rules[0]!.direction).toBe('stricter');
    expect(check.needsConfirmedEvidence).toBe(false);
    expect(checkApproval([MEAT_FLAVOR], { ...NOTE, note: false }, context()).problems).toEqual([
      'No evidence was sent. Add what you found.',
    ]);
  });

  it('a rule that’s safer than an active one needs more than a word too', () => {
    const dairy = activeRule({
      ingredient: 'natural_flavors',
      within: undefined,
      scope: 'brand',
      scopeId: 'other',
      comesFrom: ['slaughter'],
      verifiedLabels: [{ product: '00098765432109', fingerprint: 'x' }],
    });
    const rule = { ...MEAT_FLAVOR, comesFrom: ['slaughter', 'dairy'] };
    const check = checkApproval([rule], NOTE, { ...context(), rules: [dairy] });
    expect(check.needsConfirmedEvidence).toBe(true);
    expect(check.problems).toHaveLength(1);
  });

  it('takes the evidence’s kind and a real date that isn’t in the future', () => {
    const problems = (overrides: Partial<ApprovalEvidence>) =>
      checkApproval([CHEESE_ENZYMES], { ...EMAIL, ...overrides }, context()).problems;
    expect(problems({ kind: null })).toContain('Say what the evidence is.');
    expect(problems({ date: '' })).toEqual(['Say the date of the evidence.']);
    expect(problems({ date: '2026-02-30' })).toEqual(['Say the date of the evidence.']);
    expect(problems({ date: '2026-11-25' })).toEqual(['The evidence’s date is in the future.']);
    expect(problems({ date: '2026-11-24' })).toEqual([]);
  });

  it('checks what the owner found', () => {
    const problems = (link: string, note: string) =>
      checkApproval([CHEESE_ENZYMES], { ...EMAIL, own: { link, note } }, context()).problems;
    expect(problems('https://example.com/faq', '')).toEqual([]);
    expect(problems('', 'Their reply of Oct 20.')).toEqual([]);
    expect(problems(' ', ' ')).toEqual(['Add a link or a note about what you found.']);
    expect(problems('javascript:alert(1)', '')).toEqual(['That link isn’t a web address.']);
    expect(problems('', 'x'.repeat(2001))).toEqual(['Keep the note to 2000 characters.']);
  });

  it('doesn’t take the shopper’s evidence for a list that has changed since', () => {
    const changed = { ...context(), listChanged: true };
    expect(checkApproval([CHEESE_ENZYMES], EMAIL, changed).problems).toEqual([
      expect.stringContaining('The list has changed since this was sent'),
    ]);
    const own = { link: '', note: 'They wrote again, about the new recipe.' };
    expect(checkApproval([CHEESE_ENZYMES], { ...EMAIL, own }, changed).problems).toEqual([]);
  });

  it('has no rule for a product without a list', () => {
    expect(checkApproval([CHEESE_ENZYMES], EMAIL, context({ text: '' })).problems).toContain(
      'We don’t have this product’s ingredient list.',
    );
  });
});

describe('with rules the caller has checked already', () => {
  /** Valid rules for other products' enzymes and flavors, as a brand rule's products have them. */
  const others = Array.from({ length: 400 }, (_, i): SourceRule => {
    const barcode = `0009999${String(i).padStart(7, '0')}`;
    return activeRule({
      id: `other-${i}`,
      scopeId: barcode,
      ...(i % 2 === 1 && { ingredient: 'natural_flavors', within: undefined }),
      comesFrom: i % 3 === 0 ? ['slaughter'] : ['plant'],
      verifiedLabels: [{ product: barcode, fingerprint: labelFingerprint(CRACKERS) }],
    });
  });
  const anyCheese = { verifiedLabels: [{ product: '00098765432109', fingerprint: 'x' }] };
  const broader = (id: string, scope: SourceRule['scope'], scopeId: string, within?: string) =>
    activeRule({ id, scope, scopeId, within, ...anyCheese });
  const member = activeRule({
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }],
  });
  const product = { barcode: BARCODE, brand: 'b', productLine: 'l', manufacturer: 'm' };

  it.each<[string, ApprovalRule[], Partial<ApprovalContext>]>([
    ['one rule', [CHEESE_ENZYMES], {}],
    ['two rules', [CHEESE_ENZYMES, MEAT_FLAVOR], {}],
    ['two for one spot', [CHEESE_ENZYMES, { ...CHEESE_ENZYMES, comesFrom: ['plant'] }], {}],
    ['a rule for its spot', [CHEESE_ENZYMES], { rules: [activeRule()] }],
    ['a rule of its own elsewhere', [CHEESE_ENZYMES], { rules: [activeRule({ within: 'whey' })] }],
    [
      'a rule checked against an old list',
      [MEAT_FLAVOR, CHEESE_ENZYMES],
      { rules: [{ ...member, id: 'stale', within: undefined }] },
    ],
    [
      'broader rules, its own and others',
      [CHEESE_ENZYMES],
      {
        product,
        rules: [
          broader('its-brand', 'brand', 'b'),
          broader('another-brand', 'brand', 'other', 'cheese'),
          broader('its-line', 'product_line', 'l', 'cheese'),
          broader('its-maker', 'manufacturer', 'm'),
        ],
      },
    ],
    [
      'a rule for another market',
      [CHEESE_ENZYMES],
      { rules: [activeRule({ market: 'CA' })], product: { barcode: BARCODE, market: 'US' } },
    ],
    ['a rule checked again', [CHEESE_ENZYMES], { rules: [member], existing: member }],
    [
      'a broader rule, which can’t be, with another for its spot',
      [{ ...CHEESE_ENZYMES, within: null }],
      {
        rules: [broader('x', 'brand', 'z'), broader('y', 'brand', 'z')],
        existing: broader('x', 'brand', 'z'),
      },
    ],
  ])('answers the same: %s', (_, proposed, overrides) => {
    const { rules = [], ...rest } = overrides;
    // Between the others, so an answer that depended on where they are would change.
    const active = [...others.slice(0, 200), ...rules, ...others.slice(200)];
    expect(validateRules(active, knowledgeBase)).toEqual([]);
    const own = { ...EMAIL, own: { link: 'https://example.com', note: '' } };
    const check = checkApproval(proposed, own, context({ ...rest, rules: active }));
    expect(
      checkApproval(proposed, own, context({ ...rest, rules: active, rulesValid: true })),
    ).toEqual(check);
    expect(check.rules.length).toBeGreaterThan(0);
  });

  it('still checks the new rule itself', () => {
    const check = checkApproval([CHEESE_ENZYMES], EMAIL, {
      ...context({ rules: others, rulesValid: true }),
      list: { text: CRACKERS, fingerprint: '' },
    });
    expect(check.problems).toEqual([
      'The rules don’t fit together: rule new-1: a label it was checked against has no barcode or ' +
        'fingerprint.',
    ]);
  });

  it('checks them all itself otherwise, and says what’s wrong with any', () => {
    const rules = [...others, { ...others[0]!, id: 'renamed', ingredient: 'gone' }];
    for (const rulesValid of [undefined, false]) {
      expect(
        checkApproval([CHEESE_ENZYMES], EMAIL, context({ rules, rulesValid })).problems,
      ).toEqual(['The rules don’t fit together: rule renamed: unknown ingredient "gone".']);
    }
  });
});

describe('checking a rule again', () => {
  const old = activeRule({
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }],
  });
  const again = (overrides: Partial<ApprovalContext> = {}) => ({
    ...context(),
    rules: [old],
    existing: old,
    ...overrides,
  });
  const own = { link: '', note: 'They wrote again.' };

  it('takes new evidence, and shows what it brings back', () => {
    const text = 'Cheese (milk, cultures, salt, enzymes).';
    const label = matchLabel(parseLabel(text), knowledgeBase);
    const check = checkApproval(
      [CHEESE_ENZYMES],
      { ...EMAIL, own },
      {
        ...again(),
        list: { text, fingerprint: labelFingerprint(text) },
        label,
        places: labelPlaces(label, knowledgeBase),
      },
    );
    expect(check.problems).toEqual([]);
    expect(effect(check, 'vegetarian/default')).toEqual(['cant_confirm', 'yes']);
    expect(check.needsConfirmedEvidence).toBe(true);
  });

  it('refuses the evidence it had', () => {
    expect(checkApproval([CHEESE_ENZYMES], EMAIL, again()).problems).toEqual([
      'The rule’s evidence is about the old list. Add what you found about the new one.',
    ]);
  });

  it('refuses a rule that reaches nothing on the new list', () => {
    const text = 'Salt.';
    const label = matchLabel(parseLabel(text), knowledgeBase);
    const check = checkApproval(
      [CHEESE_ENZYMES],
      { ...EMAIL, own },
      {
        ...again(),
        list: { text, fingerprint: labelFingerprint(text) },
        label,
        places: labelPlaces(label, knowledgeBase),
      },
    );
    expect(check.problems).toContain('There’s no enzymes in the cheese on this product’s list.');
  });
});

describe('a broader rule', () => {
  it('isn’t checked again here: its evidence is about more than one product', () => {
    const brand = activeRule({ scope: 'brand', scopeId: 'brand-1' });
    const own = { link: '', note: 'They wrote again.' };
    const check = checkApproval(
      [{ ...CHEESE_ENZYMES, comesFrom: ['slaughter'] }],
      { ...EMAIL, own },
      { ...context(), rules: [brand], existing: brand },
    );
    expect(check.problems).toEqual([expect.stringMatching(/^Only a rule for one product/)]);
  });
});

describe('approvalKey', () => {
  const key = (rules = [CHEESE_ENZYMES], ctx = context(), release = 'r1') =>
    approvalKey(checkApproval(rules, EMAIL, ctx), ctx.list, release, EMAIL, PHOTO);

  it('is the same for the same thing, and changes with what the owner saw', () => {
    expect(key()).toBe(key());
    expect(key([{ ...CHEESE_ENZYMES, comesFrom: ['plant'] }])).not.toBe(key());
    expect(key([CHEESE_ENZYMES], context({ text: `${CRACKERS} ` }))).toBe(
      key([CHEESE_ENZYMES], context()),
    );
    expect(
      key([CHEESE_ENZYMES], context({ text: CRACKERS.replace('salt, whey', 'whey') })),
    ).not.toBe(key());
    expect(key([CHEESE_ENZYMES], context(), 'r2')).not.toBe(key());
    const brand = activeRule({
      scope: 'brand',
      scopeId: 'brand-1',
      within: undefined,
      verifiedLabels: [{ product: '00098765432109', fingerprint: 'x' }],
    });
    expect(key([CHEESE_ENZYMES], { ...context(), rules: [brand] })).not.toBe(key());
  });

  it('changes with the evidence, so nothing else can be put under what was confirmed', () => {
    const ctx = context();
    const check = checkApproval([CHEESE_ENZYMES], EMAIL, ctx);
    const on = (evidence: Partial<ApprovalEvidence>, theirs: typeof PHOTO | null = PHOTO) =>
      approvalKey(check, ctx.list, 'r1', { ...EMAIL, ...evidence }, theirs);
    const keys = [
      on({}),
      on({ kind: 'certification' }),
      on({ date: '2026-10-21' }),
      on({ own: { link: '', note: 'One.' } }),
      on({ own: { link: '', note: 'Another.' } }),
      on({ own: { link: 'https://example.com', note: '' } }),
      on({}, null),
      on({}, { ...PHOTO, file_path: 'a/c.jpg' }),
      on({}, { ...PHOTO, id: 'e2' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
    expect(on({})).toBe(on({}));
  });

  it('changes with the product, when only the barcode says which', () => {
    const ctx = context();
    const own = { ...EMAIL, photo: false, own: { link: '', note: 'Their site says so.' } };
    const check = checkApproval([CHEESE_ENZYMES], own, ctx);
    const of = (barcode: string | null) => approvalKey(check, ctx.list, 'r1', own, null, barcode);
    expect(check.problems).toEqual([]);
    expect(of(BARCODE)).toBe(of(BARCODE));
    expect(of(BARCODE)).not.toBe(of('00098765432109'));
    expect(of(BARCODE)).not.toBe(of(null));
    // As before there was a way without one, so a page and a function of different ages agree.
    expect(of(null)).toBe(approvalKey(check, ctx.list, 'r1', own, null));
  });
});
