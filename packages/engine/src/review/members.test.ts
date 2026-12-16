import { describe, expect, it } from 'vitest';
import { knowledgeBase } from '../knowledge-base';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import type { BrandProduct, BrandRule } from '../rules/brand';
import { contentHash, labelFingerprint, tidySpacing } from '../rules/fingerprint';
import { validateRules, type SourceRule } from '../rules/rules';
import { checkApproval, type ApprovalCheck } from './approval';
import {
  brandEvidenceProblems,
  checkMember,
  draftsKey,
  memberKey,
  memberRules,
  readMember,
  recheckMember,
  type BrandEvidence,
  type MemberCheck,
  type MemberContext,
} from './members';
import { labelPlaces } from './places';

const TODAY = '2026-12-14';
const BARCODE = '00046100019948';
const OTHER_BARCODE = '00046100019955';

// A shredded cheese, with its enzymes in the cheese.
const SHREDDED = 'Cheese (pasteurized milk, cheese culture, salt, enzymes), potato starch.';
// Sargento's Medium Asiago as the hosted project had it on 2026-12-14 (brand.test.ts): its enzymes
// aren't printed inside anything.
const SARGENTO_LIST = 'PASTEURIZED MILK, CHEESE CULTURE, SALT, ENZYMES.';
const TWO_CHEESES =
  'Cheddar cheese (milk, salt, enzymes), romano cheese (milk, salt, enzymes), salt.';

const RULE: BrandRule = {
  brandTexts: ['sargento'],
  brandOwners: ['sargento foods inc'],
  market: 'US',
  ingredient: 'enzymes',
  within: 'cheese',
  comesFrom: ['fermentation_additive'],
  evidence: { kind: 'manufacturer_statement', date: '2026-12-01' },
  exceptions: [],
};

const EVIDENCE: BrandEvidence = {
  kind: 'manufacturer_statement',
  date: '2026-12-01',
  link: 'https://example.com/faq',
  note: 'Their reply of Dec 1: the enzymes in all their cheeses are microbial.',
};

/** Sargento's Medium Asiago, with a list (or none) and other facts. */
function product(text: string | null = SHREDDED, facts: Partial<BrandProduct> = {}) {
  const barcode = facts.barcode ?? BARCODE;
  return readMember(
    {
      facts: {
        barcode,
        name: 'Medium Asiago',
        brandName: 'SARGENTO',
        brandOwner: 'Sargento Foods Inc',
        ...facts,
      },
      product: { barcode, ...(facts.market !== undefined && { market: facts.market }) },
      list: text === null ? null : { text, fingerprint: labelFingerprint(text) },
    },
    knowledgeBase,
  );
}

function context(overrides: Partial<MemberContext> = {}): MemberContext {
  return {
    rules: [],
    members: new Set(),
    kb: knowledgeBase,
    release: 'r1',
    today: TODAY,
    ...overrides,
  };
}

/** An active product rule for the brand rule's spot on the product. */
function productRule(overrides: Partial<SourceRule> = {}): SourceRule {
  return {
    id: '40000000-0000-0000-0000-000000000001',
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    within: 'cheese',
    comesFrom: ['fermentation_additive'],
    verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(SHREDDED) }],
    evidence: { kind: 'manufacturer_statement', date: '2026-12-01' },
    ...overrides,
  };
}

const effect = (check: ApprovalCheck, preset: string) => {
  const found = check.effects.find((e) => `${e.diet}/${e.preset}` === preset);
  return found && [found.before, found.after];
};

/** The check of a member that's ready, or a failed test. */
function ready(result: MemberCheck) {
  if (result.state !== 'ready') throw new Error(`Expected ready: ${JSON.stringify(result)}`);
  return result;
}

describe('readMember', () => {
  it('reads nothing for a product without a list', () => {
    const read = product(null);
    expect(read).toMatchObject({ list: null, label: null, places: [], ingredients: [] });
    expect(read.facts.barcode).toBe(BARCODE);
    expect(read.product).toEqual({ barcode: BARCODE });
  });

  it('reads its list with the ingredient database, and names each ingredient on it once, sorted', () => {
    const read = product(TWO_CHEESES);
    const label = matchLabel(parseLabel(TWO_CHEESES), knowledgeBase);
    expect(read.label).toEqual(label);
    expect(read.places).toEqual(labelPlaces(label, knowledgeBase));
    // Salt is on it three times, and the cheeses' enzymes and milk twice.
    expect(read.ingredients).toEqual(['cheese', 'enzymes', 'milk_derivatives', 'salt']);
    expect(read.list).toEqual({ text: TWO_CHEESES, fingerprint: labelFingerprint(TWO_CHEESES) });
  });
});

describe('memberRules', () => {
  const other = (overrides: Partial<SourceRule> = {}) =>
    productRule({
      id: '40000000-0000-0000-0000-000000000002',
      scopeId: OTHER_BARCODE,
      verifiedLabels: [{ product: OTHER_BARCODE, fingerprint: labelFingerprint(SHREDDED) }],
      ...overrides,
    });

  it('keeps the rules for the ingredients on its list, whatever their scope or product', () => {
    const read = product();
    expect(read.ingredients).toEqual(expect.arrayContaining(['enzymes', 'salt']));
    const brandWide = productRule({ id: 'brand', scope: 'brand', scopeId: 'sargento' });
    const elsewhere = other();
    const salt = productRule({ id: 'salt', ingredient: 'salt', within: undefined });
    // Neither on its list nor the brand rule's ingredient.
    const whey = productRule({ id: 'whey', ingredient: 'whey', within: undefined });
    const wheyElsewhere = other({ id: 'whey-elsewhere', ingredient: 'whey', within: undefined });
    expect(
      memberRules([brandWide, whey, elsewhere, salt, wheyElsewhere], RULE, read).map((r) => r.id),
    ).toEqual(['brand', elsewhere.id, 'salt']);
  });

  it('keeps the product’s own rule for the brand rule’s ingredient, even when its list doesn’t have it', () => {
    const read = product('Salt.');
    expect(read.ingredients).toEqual(['salt']);
    const own = productRule();
    const brandWide = productRule({ id: 'brand', scope: 'brand', scopeId: BARCODE });
    expect(memberRules([other(), own, brandWide], RULE, read)).toEqual([own]);
    expect(memberRules([own], RULE, product(null))).toEqual([own]);
  });

  it('keeps its own rule for the ingredient at another spot, which checkMember doesn’t count', () => {
    const read = product('Salt.');
    const elsewhere = productRule({ within: 'whey' });
    const rules = memberRules([elsewhere], RULE, read);
    expect(rules).toEqual([elsewhere]);
    expect(checkMember(RULE, EVIDENCE, read, context({ rules }))).toEqual({
      state: 'not_at_spot',
    });
  });
});

describe('checkMember', () => {
  it('takes in a product of the brand, with what its rule says, what it changes, and a key', () => {
    const read = product();
    const result = ready(checkMember(RULE, EVIDENCE, read, context()));
    expect(result.check.problems).toEqual([]);
    expect(result.check.rules).toHaveLength(1);
    expect(result.check.rules[0]!.rule).toEqual({
      ingredient: 'enzymes',
      within: 'cheese',
      comesFrom: ['fermentation_additive'],
    });
    expect(result.check.rules[0]!.statement).toMatch(/^The enzymes in the cheese come only from /);
    expect(result.check.effects).toHaveLength(
      knowledgeBase.diets.reduce((n, d) => n + d.presets.length, 0),
    );
    expect(effect(result.check, 'vegetarian/default')).toEqual(['cant_confirm', 'yes']);
    expect(result.key).toMatch(/^[0-9a-f]{16}$/);
    expect(result.key).toBe(memberKey(result.check, read.list!, 'r1', EVIDENCE, BARCODE));
  });

  it('is the same check the owner’s own evidence gets for one product', () => {
    const read = product();
    const result = ready(checkMember(RULE, EVIDENCE, read, context()));
    const check = checkApproval(
      [{ ingredient: 'enzymes', within: 'cheese', comesFrom: ['fermentation_additive'] }],
      {
        kind: EVIDENCE.kind,
        date: EVIDENCE.date,
        photo: false,
        link: false,
        note: false,
        own: { link: EVIDENCE.link!, note: EVIDENCE.note! },
      },
      {
        product: read.product,
        list: read.list!,
        label: read.label!,
        places: read.places,
        rules: [],
        kb: knowledgeBase,
        today: TODAY,
        listChanged: false,
        existing: null,
      },
    );
    expect(result.check).toEqual(check);
  });

  it.each<[string, Partial<BrandProduct>, string]>([
    ['another brand', { brandName: 'KRAFT', brandOwner: 'Kraft Heinz Foods Company' }, 'brand'],
    ['another maker', { brandOwner: 'Other Foods Inc' }, 'maker'],
    ['another market', { market: 'CA' }, 'market'],
    ['a store’s own barcode', { barcode: '00246100019948' }, 'store_barcode'],
  ])('doesn’t take in a product with %s', (_, facts, why) => {
    expect(checkMember(RULE, EVIDENCE, product(SHREDDED, facts), context())).toEqual({
      state: 'not_taken_in',
      why,
    });
  });

  it('says which exception leaves a product out, by its barcode or by words in its name', () => {
    for (const exception of [{ barcode: BARCODE }, { words: 'asiago' }]) {
      const rule = { ...RULE, exceptions: [{ words: 'reserve' }, exception] };
      expect(checkMember(rule, EVIDENCE, product(), context())).toEqual({
        state: 'not_taken_in',
        why: 'exception',
        exception,
      });
    }
  });

  it('asks whether it takes a product in before whether we have its list', () => {
    expect(checkMember(RULE, EVIDENCE, product(null, { brandName: 'KRAFT' }), context())).toEqual({
      state: 'not_taken_in',
      why: 'brand',
    });
    expect(checkMember(RULE, EVIDENCE, product(null), context())).toEqual({ state: 'no_list' });
  });

  it('has nothing to check without a list, even with an active rule for the spot', () => {
    const rule = productRule();
    expect(
      checkMember(RULE, EVIDENCE, product(null), context({ rules: [rule], members: new Set() })),
    ).toEqual({ state: 'no_list' });
  });

  it('a product another rule covers isn’t a member, and one of its own is', () => {
    const rule = productRule();
    expect(checkMember(RULE, EVIDENCE, product(), context({ rules: [rule] }))).toEqual({
      state: 'has_rule',
      ruleId: rule.id,
    });
    expect(
      checkMember(
        RULE,
        EVIDENCE,
        product(),
        context({ rules: [rule], members: new Set([rule.id]) }),
      ),
    ).toEqual({ state: 'member', ruleId: rule.id });
  });

  it('finds the product’s rule for the spot even when its list has lost the ingredient', () => {
    // A new recipe without the cheese: the rules are those admin-review checks it with.
    const read = product('Salt.');
    const rule = productRule({ comesFrom: ['slaughter'] });
    const rules = memberRules([rule], RULE, read);
    expect(checkMember(RULE, EVIDENCE, read, context({ rules }))).toEqual({
      state: 'has_rule',
      ruleId: rule.id,
    });
    const member = productRule();
    expect(
      checkMember(
        RULE,
        EVIDENCE,
        read,
        context({ rules: memberRules([member], RULE, read), members: new Set([member.id]) }),
      ),
    ).toEqual({ state: 'member', ruleId: member.id });
    // Without it, the product would look like one the brand rule has nothing to say about.
    expect(checkMember(RULE, EVIDENCE, read, context())).toEqual({ state: 'not_at_spot' });
  });

  it('finds the rule for a spot without `within` only for a brand rule without one', () => {
    const anywhere = productRule({ within: undefined, comesFrom: ['slaughter'] });
    const rule = { ...RULE, within: undefined };
    expect(
      checkMember(rule, EVIDENCE, product(SARGENTO_LIST), context({ rules: [anywhere] })),
    ).toEqual({ state: 'has_rule', ruleId: anywhere.id });
    expect(checkMember(RULE, EVIDENCE, product(), context({ rules: [anywhere] })).state).toBe(
      'ready',
    );
  });

  it.each<[string, Partial<SourceRule>]>([
    ['another spot in the product', { within: 'whey' }],
    ['another ingredient', { ingredient: 'whey', within: undefined }],
    [
      'another product',
      {
        scopeId: OTHER_BARCODE,
        verifiedLabels: [{ product: OTHER_BARCODE, fingerprint: labelFingerprint(SHREDDED) }],
      },
    ],
    ['another market', { market: 'CA' }],
    ['a broader scope', { scope: 'brand', scopeId: BARCODE }],
  ])('doesn’t count a rule for %s', (_, overrides) => {
    const other = productRule(overrides);
    // Not even when it's one of the brand rule's own.
    const result = checkMember(
      RULE,
      EVIDENCE,
      product(),
      context({ rules: [other], members: new Set([other.id]) }),
    );
    expect(result.state).toBe('ready');
  });

  it('needs the ingredient at the brand rule’s spot on the list', () => {
    expect(checkMember(RULE, EVIDENCE, product('Pasteurized milk, salt.'), context())).toEqual({
      state: 'not_at_spot',
    });
    // Sargento's own list has enzymes, but not in a cheese.
    expect(checkMember(RULE, EVIDENCE, product(SARGENTO_LIST), context())).toEqual({
      state: 'not_at_spot',
    });
    const anywhere = { ...RULE, within: undefined };
    expect(checkMember(anywhere, EVIDENCE, product(SARGENTO_LIST), context()).state).toBe('ready');
  });

  it('refuses a product the engine won’t approve, and still keys what the owner saw', () => {
    const result = checkMember(RULE, { ...EVIDENCE, date: '2026-12-15' }, product(), context());
    expect(result).toMatchObject({
      state: 'refused',
      problems: ['The evidence’s date is in the future.'],
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
  });

  it('refuses a rule that names every place the ingredient can come from', () => {
    const every = knowledgeBase.ingredients.find((i) => i.id === 'enzymes')!.mayComeFrom!;
    const result = checkMember({ ...RULE, comesFrom: every }, EVIDENCE, product(), context());
    expect(result.state).toBe('refused');
    expect(result.state === 'refused' && result.problems).toContain(
      'That’s every place the enzymes in the cheese can come from, so the rule would say nothing.',
    );
  });
});

describe('next to thousands of other products’ rules', () => {
  /** Active rules for other products' enzymes in their cheese, as a big brand rule's members are. */
  const others = (comesFrom: string[], count = 5000) =>
    Array.from({ length: count }, (_, i): SourceRule => {
      const barcode = `0009999${String(i).padStart(7, '0')}`;
      return productRule({
        id: `50000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
        scopeId: barcode,
        comesFrom,
        verifiedLabels: [{ product: barcode, fingerprint: labelFingerprint(SHREDDED) }],
      });
    });
  const thousands = others(RULE.comesFrom);
  const brandWide = productRule({
    id: 'brand-wide',
    scope: 'brand',
    scopeId: 'sargento',
    within: undefined,
    comesFrom: ['slaughter'],
    verifiedLabels: [{ product: OTHER_BARCODE, fingerprint: 'v2:other' }],
  });
  const own = productRule({ id: 'own', within: undefined, comesFrom: ['plant'] });
  const sargento = (text?: string) => {
    const read = product(text);
    return { ...read, product: { ...read.product, brand: 'sargento' } };
  };

  it.each([
    ['ready', sargento(), []],
    ['ready', sargento(TWO_CHEESES), []],
    ['ready', sargento(), [brandWide, own]],
    ['has_rule', sargento(), [productRule()]],
    ['refused', sargento('Cheese (milk, salt, animal enzymes).'), []],
    ['not_at_spot', sargento(SARGENTO_LIST), []],
  ])('a product’s answer is the same as without them: %s', (state, read, rules) => {
    const active = [...rules, ...thousands];
    expect(validateRules(active)).toEqual([]);
    const check = (over: Partial<MemberContext>) =>
      checkMember(RULE, EVIDENCE, read, context(over));
    const alone = check({ rules });
    expect(alone.state).toBe(state);
    expect(check({ rules: active, rulesValid: true })).toEqual(alone);
    // And the same as when each product's check goes through every rule itself.
    expect(check({ rules: active })).toEqual(alone);
  });

  it('so is a member’s that’s checked again', () => {
    const member = productRule({ verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }] });
    const again = (over: Partial<MemberContext>) =>
      recheckMember(RULE, EVIDENCE, member, sargento(), context(over));
    const alone = again({ rules: [member, brandWide] });
    expect(alone.state).toBe('ready');
    const active = [member, brandWide, ...thousands];
    expect(again({ rules: active, rulesValid: true })).toEqual(alone);
    expect(again({ rules: active })).toEqual(alone);
  });

  it('still compares what it says with where other products’ rules say it comes from', () => {
    // Stricter than the database's list; safer than rules that say slaughter.
    const egg: BrandRule = { ...RULE, ingredient: 'lecithin', comesFrom: ['egg'] };
    const read = product('Cheese (milk, lecithin).');
    const slaughter = others(['slaughter']).map((r) => ({ ...r, ingredient: 'lecithin' }));
    const check = (over: Partial<MemberContext>) =>
      ready(checkMember(egg, EVIDENCE, read, context(over))).check;
    expect(check({}).rules[0]!.direction).toBe('stricter');
    expect(check({}).needsConfirmedEvidence).toBe(false);
    const met = check({ rules: slaughter, rulesValid: true });
    expect(met.rules[0]!.direction).toBe('mixed');
    expect(met.needsConfirmedEvidence).toBe(true);
    expect(met).toEqual(check({ rules: slaughter }));
  });

  it('doesn’t check the others again for each product', () => {
    // Checking a rule reads its evidence; nothing else about another product's rule does.
    let reads = 0;
    const watched = thousands.map((rule) => ({
      ...rule,
      get evidence() {
        reads++;
        return rule.evidence;
      },
    }));
    ready(checkMember(RULE, EVIDENCE, product(), context({ rules: watched, rulesValid: true })));
    expect(reads).toBe(0);
    ready(checkMember(RULE, EVIDENCE, product(), context({ rules: watched })));
    expect(reads).toBeGreaterThanOrEqual(watched.length);
  });
});

describe('memberKey', () => {
  const read = product();
  const { check } = ready(checkMember(RULE, EVIDENCE, read, context()));
  const list = read.list!;
  const key = (
    overrides: {
      check?: ApprovalCheck;
      fingerprint?: string;
      release?: string;
      evidence?: Partial<BrandEvidence>;
      barcode?: string;
    } = {},
  ) =>
    memberKey(
      overrides.check ?? check,
      { fingerprint: overrides.fingerprint ?? list.fingerprint },
      overrides.release ?? 'r1',
      { ...EVIDENCE, ...overrides.evidence },
      overrides.barcode ?? BARCODE,
    );

  it('is 16 hex digits, and the same for the same thing', () => {
    expect(key()).toMatch(/^[0-9a-f]{16}$/);
    expect(key()).toBe(key());
    const again = ready(checkMember(RULE, EVIDENCE, product(), context())).check;
    expect(key({ check: again })).toBe(key());
  });

  it('changes with what the owner saw: the list, the release, the evidence, the product and what it changes', () => {
    const changed = check.effects.map((e, i) => (i === 0 ? { ...e, after: 'no' as const } : e));
    const keys = [
      key(),
      key({ fingerprint: labelFingerprint(`${SHREDDED} Salt.`) }),
      key({ release: 'r2' }),
      key({ evidence: { kind: 'certification' } }),
      key({ evidence: { date: '2026-12-02' } }),
      key({ evidence: { link: 'https://example.com/other' } }),
      key({ evidence: { link: null } }),
      key({ evidence: { note: 'Another reply.' } }),
      key({ evidence: { note: null } }),
      key({ barcode: OTHER_BARCODE }),
      key({ check: { ...check, effects: changed } }),
      key({ check: { ...check, rules: [{ ...check.rules[0]!, statement: 'Something else.' }] } }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('changes with the rules a product’s rule meets', () => {
    const related = [{ kind: 'overrides' as const, ruleId: 'r-9', text: 'A rule for the brand.' }];
    const met = { ...check, rules: [{ ...check.rules[0]!, related }] };
    expect(key({ check: met })).not.toBe(key());
  });
});

describe('recheckMember', () => {
  // A member checked against the list before the recipe changed.
  const member = productRule({ verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }] });
  const recheck = (
    read = product(),
    evidence = EVIDENCE,
    rule: BrandRule = RULE,
    rules: SourceRule[] = [member],
  ) =>
    recheckMember(rule, evidence, member, read, {
      rules,
      kb: knowledgeBase,
      release: 'r1',
      today: TODAY,
    });

  it('takes a changed list on the brand rule’s own evidence, where a product rule needs new evidence', () => {
    const read = product();
    const result = ready(recheck(read));
    expect(result.check.problems).toEqual([]);
    expect(result.check.rules[0]!.statement).toMatch(/^The enzymes in the cheese come only from /);
    expect(effect(result.check, 'vegetarian/default')).toEqual(['cant_confirm', 'yes']);
    expect(result.key).toBe(memberKey(result.check, read.list!, 'r1', EVIDENCE, BARCODE));

    // The member as an ordinary product rule, checked again on the evidence it had.
    const plain = checkApproval(
      [{ ingredient: 'enzymes', within: 'cheese', comesFrom: ['fermentation_additive'] }],
      {
        kind: 'manufacturer_statement',
        date: '2026-12-01',
        photo: true,
        link: false,
        note: false,
        own: null,
      },
      {
        product: read.product,
        list: read.list!,
        label: read.label!,
        places: read.places,
        rules: [member],
        kb: knowledgeBase,
        today: TODAY,
        listChanged: true,
        existing: member,
      },
    );
    expect(plain.problems).toEqual([
      'The rule’s evidence is about the old list. Add what you found about the new one.',
    ]);
  });

  it('doesn’t check again a product the brand rule wouldn’t take in now', () => {
    const exception = { words: 'medium asiago' };
    expect(recheck(product(), EVIDENCE, { ...RULE, exceptions: [exception] })).toEqual({
      state: 'not_taken_in',
      why: 'exception',
      exception,
    });
    expect(recheck(product(SHREDDED, { brandOwner: 'Other Foods Inc' }))).toEqual({
      state: 'not_taken_in',
      why: 'maker',
    });
  });

  it('has nothing to check without a list', () => {
    expect(recheck(product(null))).toEqual({ state: 'no_list' });
  });

  it('refuses a new list without the ingredient at the spot, or evidence from the future', () => {
    const gone = recheck(product('Pasteurized milk, salt.'));
    expect(gone.state).toBe('refused');
    expect(gone.state === 'refused' && gone.problems).toContain(
      'There’s no enzymes in the cheese on this product’s list.',
    );
    expect(recheck(product(), { ...EVIDENCE, date: '2026-12-15' })).toMatchObject({
      state: 'refused',
      problems: ['The evidence’s date is in the future.'],
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
  });
});

describe('draftsKey', () => {
  const a = { barcode: BARCODE, key: '0123456789abcdef' };
  const b = { barcode: OTHER_BARCODE, key: 'fedcba9876543210' };

  it('starts with how many there are, then a hash', () => {
    expect(draftsKey([a, b])).toMatch(/^2:[0-9a-f]{16}$/);
    expect(draftsKey([])).toBe(`0:${contentHash('')}`);
  });

  it('doesn’t depend on their order', () => {
    expect(draftsKey([a, b])).toBe(draftsKey([b, a]));
  });

  it('changes when a product or its key does', () => {
    const keys = [
      draftsKey([a, b]),
      draftsKey([a]),
      draftsKey([a, { ...b, key: 'fedcba9876543211' }]),
      draftsKey([a, { ...b, barcode: '00046100019962' }]),
      // The same keys for other products.
      draftsKey([
        { ...a, key: b.key },
        { ...b, key: a.key },
      ]),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('brandEvidenceProblems', () => {
  const problems = (overrides: Partial<BrandEvidence>) =>
    brandEvidenceProblems({ ...EVIDENCE, ...overrides }, TODAY);

  it('takes a maker’s statement or a certification', () => {
    expect(problems({})).toEqual([]);
    expect(problems({ kind: 'certification' })).toEqual([]);
  });

  it.each(['label_qualifier', 'community_report'] as const)('refuses a %s', (kind) => {
    expect(problems({ kind })).toEqual([
      'Only a maker’s statement or a certification can make a brand rule.',
    ]);
  });

  it('needs a real date that isn’t in the future', () => {
    expect(problems({ date: '' })).toEqual(['Give the date of the evidence.']);
    expect(problems({ date: '2026-02-30' })).toEqual(['Give the date of the evidence.']);
    expect(problems({ date: '2026-12-15' })).toEqual(['The evidence’s date is in the future.']);
    expect(problems({ date: TODAY })).toEqual([]);
  });

  it('needs a link or a note, or both', () => {
    const neither = ['Add the maker’s statement or the certification: a link or a note.'];
    expect(problems({ link: null, note: null })).toEqual(neither);
    expect(problems({ link: ' ', note: '\n' })).toEqual(neither);
    expect(problems({ note: null })).toEqual([]);
    expect(problems({ link: null })).toEqual([]);
  });

  it('takes only a web address as a link', () => {
    const notWeb = ['That link isn’t a web address.'];
    expect(problems({ link: 'javascript:alert(1)' })).toEqual(notWeb);
    expect(problems({ link: 'example.com/faq' })).toEqual(notWeb);
    expect(problems({ link: ' https://example.com/faq ' })).toEqual([]);
  });

  it('keeps the note to 2000 characters', () => {
    expect(problems({ note: 'x'.repeat(2001) })).toEqual(['Keep the note to 2000 characters.']);
    expect(problems({ note: ` ${'x'.repeat(2000)} ` })).toEqual([]);
  });

  it('says every problem at once', () => {
    expect(
      problems({ kind: 'community_report', date: '2026-12-15', link: null, note: null }),
    ).toHaveLength(3);
  });
});

describe('contentHash', () => {
  it('is 16 hex digits, the same for the same text', () => {
    expect(contentHash('Salt')).toMatch(/^[0-9a-f]{16}$/);
    expect(contentHash('Salt')).toBe(contentHash('Salt'));
  });

  it('differs for different text, spacing and case included', () => {
    const hashes = ['Salt', 'salt', 'Salt ', ' Salt', 'Sugar', ''].map(contentHash);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('is two 32-bit FNV-1a: an empty text is their two seeds', () => {
    expect(contentHash('')).toBe('811c9dc501000193');
  });

  it('is what a label’s fingerprint is made of, after its version and tidying', () => {
    const text = '\n Cheese (Milk, Salt),\n\tWhey.  ';
    expect(labelFingerprint(text)).toBe(`v2:${contentHash(tidySpacing(text))}`);
    expect(labelFingerprint(text)).toBe(`v2:${contentHash('Cheese (Milk, Salt), Whey.')}`);
    // As the hosted project fingerprinted Sargento's list.
    expect(contentHash(SARGENTO_LIST)).toBe('1ba84b0ed640b760');
  });
});
