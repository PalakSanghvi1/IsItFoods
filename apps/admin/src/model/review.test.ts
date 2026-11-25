import { describe, expect, it } from 'vitest';
import {
  approvalKey,
  buildRelease,
  checkApproval,
  knowledgeBase as kb,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  openPlaces,
  parseLabel,
  placeRefs,
  reviewSuggestion,
  type EvidenceReading,
} from '@isitfoods/engine';
import type { Lookup, RuleRow, StoredCheck, Suggestion } from '../api/types.ts';
import {
  approvalContext,
  checkNow,
  claimAnswer,
  entryName,
  presetName,
  readProduct,
  sourceRule,
  spotsOn,
  startingRules,
} from './review.ts';

const BARCODE = '00012345678905';
const TODAY = '2026-11-24';
const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey, natural flavors.';
const release = buildRelease(kb, []);

function lookup(text = LIST): Lookup {
  return {
    barcode: BARCODE,
    found: true,
    product: {
      name: 'Cheddar Crackers',
      brand: '[Brand]',
      size: '8 oz',
      claims: null,
      brand_id: 'brand-1',
      product_line_id: null,
      manufacturer_id: null,
    },
    ingredients: {
      text,
      source: 'usda',
      source_date: '2026-10-22',
      fingerprint: labelFingerprint(text),
    },
    attribution: null,
  };
}

function rule(overrides: Partial<RuleRow> = {}): RuleRow {
  return {
    id: '30000000-0000-0000-0000-000000000001',
    scope: 'product',
    scope_id: BARCODE,
    market: 'US',
    product: null,
    ingredient_id: 'enzymes',
    within_ingredient_id: 'cheese',
    comes_from: ['slaughter'],
    evidence_kind: 'manufacturer_statement',
    evidence_date: '2026-01-01',
    status: 'active',
    verified_at: '2026-01-02T00:00:00Z',
    created_at: '2026-01-02T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    submission_id: null,
    labels: [
      {
        barcode: BARCODE,
        fingerprint: labelFingerprint(LIST),
        checked_at: '2026-01-02T00:00:00Z',
        current_fingerprint: labelFingerprint(LIST),
      },
    ],
    evidence: null,
    ...overrides,
  };
}

/** The whey example: the evidence is about the enzymes in the cheese. */
function reading(text = LIST): EvidenceReading {
  const places = labelPlaces(matchLabel(parseLabel(text), kb), kb);
  return {
    summary: 'An email from [Brand] consumer affairs.',
    source: { kind: 'maker_statement', from: '[Brand] consumer affairs', date: '2026-10-20' },
    products: { covers: 'this_product', named: 'Cheddar Crackers' },
    facts: [
      {
        place: places.find((p) => p.ingredient === 'enzymes')!.number,
        sources: ['fermentation_additive'],
        says: 'only',
        otherSource: '',
        foundIn: 'photo',
        quote: 'The cheese is made with microbial enzymes',
      },
    ],
    instructions: '',
    answer: 'not_addressed',
    unreadable: [],
  };
}

function suggestion(overrides: Partial<Suggestion> = {}): Suggestion {
  return {
    id: '50000000-0000-0000-0000-000000000001',
    status: 'pending',
    created_at: '2026-11-24T10:00:00Z',
    updated_at: '2026-11-24T10:00:00Z',
    claim: 'Purified additives made by fermentation',
    barcode: BARCODE,
    ingredient_id: 'whey',
    comes_from: ['fermentation_additive'],
    requested_scope: 'product_line',
    direction: 'mixed',
    safer_for: [],
    stricter_for: [],
    label_fingerprint: labelFingerprint(LIST),
    label_source: 'usda',
    label_date: '2026-10-22',
    decision_notes: null,
    shopper: { id: 'abcdef12', earlier: 0, accepted: 0 },
    evidence: {
      id: '40000000-0000-0000-0000-000000000001',
      kind: null,
      file_path: 'a/b.jpg',
      link: null,
      note: null,
      evidence_date: null,
    },
    lookup: lookup(),
    ai_check: null,
    ai_checked_at: null,
    ai_check_attempts: 0,
    ai_check_claimed_at: null,
    ai_check_error: null,
    rules: [],
    actions: [],
    ...overrides,
  };
}

/** A check as submit-correction stores it. */
function stored(item = suggestion()): StoredCheck {
  const product = readProduct(item.lookup, [], kb)!;
  const read = reading();
  return {
    version: 3,
    checkedWith: {
      model: 'claude-haiku-5-5',
      prompt: '2',
      release: release.version,
      list: { fingerprint: product.list.fingerprint, source: 'usda', date: '2026-10-22' },
      linkRead: null,
    },
    reading: read,
    places: placeRefs(openPlaces(product.places, 'whey')),
    review: reviewSuggestion(read, {
      claim: {
        ingredient: 'whey',
        comesFrom: 'fermentation_additive',
        scope: 'product_line',
        fingerprint: item.label_fingerprint,
      },
      product: product.product,
      productName: 'Cheddar Crackers',
      brandName: '[Brand]',
      list: product.list,
      label: product.label,
      places: product.places,
      rules: [],
      kb,
      hasPhoto: true,
      linkRead: null,
      today: TODAY,
    }),
  };
}

const now = (item: Suggestion, rows: RuleRow[] = [], using = release) =>
  checkNow(item, readProduct(item.lookup, rows, kb), using, TODAY);

describe('readProduct', () => {
  it('reads the list, with the active rules for what’s on it, by id', () => {
    const rows = [
      rule({ id: '30000000-0000-0000-0000-000000000009' }),
      rule({ id: '30000000-0000-0000-0000-000000000002', status: 'retired' }),
      rule({ id: '30000000-0000-0000-0000-000000000003', ingredient_id: 'glycerin' }),
      rule({ id: '30000000-0000-0000-0000-000000000001', scope: 'brand', scope_id: 'brand-1' }),
    ];
    const product = readProduct(lookup(), rows, kb)!;
    expect(product.rules.map((r) => r.id)).toEqual([
      '30000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000009',
    ]);
    expect(product.product).toEqual({ barcode: BARCODE, brand: 'brand-1' });
    expect(product.places.map((p) => p.ingredient)).toContain('whey');
  });

  it('is null without a product or a list', () => {
    expect(readProduct(null, [], kb)).toBeNull();
    expect(readProduct({ ...lookup(), ingredients: null }, [], kb)).toBeNull();
  });
});

describe('checkNow', () => {
  it('checks the stored reading again, and says when nothing has changed', () => {
    const check = now(suggestion({ ai_check: stored() }));
    expect(check).toMatchObject({ kind: 'fresh', same: true });
    if (check.kind === 'none') throw new Error('not checked');
    expect(check.review.title).toBe('The evidence supports a different rule');
    expect(check.review.rules[0]!.rule).toMatchObject({ ingredient: 'enzymes', within: 'cheese' });
  });

  it('finds a rule made since, which the stored check couldn’t know about', () => {
    const check = now(suggestion({ ai_check: stored() }), [rule()]);
    expect(check).toMatchObject({ kind: 'fresh', same: false });
    if (check.kind === 'none') throw new Error('not checked');
    expect(check.review.checks.find((c) => c.id === 'conflict')).toMatchObject({ status: 'warn' });
  });

  it('shows only what was stored when the numbers in the reading may mean something else', () => {
    const moved = 'Whey, natural flavors, cheese (milk, cultures, salt, enzymes), wheat flour.';
    const item = suggestion({ ai_check: stored(), lookup: lookup(moved) });
    expect(now(item)).toEqual({ kind: 'stored', review: item.ai_check!.review });
    const old: StoredCheck = { ...stored(), version: 2 };
    delete old.places;
    expect(now(suggestion({ ai_check: old }), [], { ...release, version: 'x' }).kind).toBe(
      'stored',
    );
    expect(now(suggestion({ ai_check: old })).kind).toBe('fresh');
  });

  it('never checks a reading again on another list, even with the same places', () => {
    const longer = suggestion({
      ai_check: stored(),
      lookup: lookup(`${LIST.slice(0, -1)}, salt.`),
    });
    expect(now(longer).kind).toBe('stored');
    // With nothing to point at, the list doesn't matter, and no rule is drafted from it.
    const empty = stored();
    empty.reading!.facts = [];
    const check = now({ ...longer, ai_check: empty });
    expect(check.kind).toBe('fresh');
    if (check.kind === 'none') throw new Error('not checked');
    expect(check.review.checks.map((c) => c.id)).toContain('list_changed');
  });

  it('says when it hasn’t been checked, and never without the product’s list', () => {
    expect(now(suggestion())).toEqual({ kind: 'none' });
    const gone = suggestion({ ai_check: stored(), lookup: { ...lookup(), ingredients: null } });
    expect(now(gone).kind).toBe('stored');
  });
});

describe('what the editor starts with', () => {
  it('the suggested rules', () => {
    const item = suggestion({ ai_check: stored() });
    const product = readProduct(item.lookup, [], kb)!;
    expect(startingRules(item, item.ai_check!.review, product)).toEqual([
      { ingredient: 'enzymes', within: 'cheese', comesFrom: ['fermentation_additive'] },
    ]);
  });

  it('or the claim’s ingredient, with nothing said about it yet', () => {
    const product = readProduct(lookup(), [], kb)!;
    expect(startingRules(suggestion(), null, product)).toEqual([
      { ingredient: 'whey', within: null, comesFrom: [] },
    ]);
    // Something else, or an ingredient that has gone from the list: the first place there is.
    expect(startingRules(suggestion({ ingredient_id: null }), null, product)[0]).toMatchObject({
      ingredient: product.places[0]!.ingredient,
    });
  });

  it('each spot on the list, inside and anywhere', () => {
    const { places } = readProduct(lookup(), [], kb)!;
    const spots = spotsOn(places, kb);
    expect(spots).toContainEqual({
      ingredient: 'enzymes',
      within: 'cheese',
      name: 'Enzymes (in cheese)',
    });
    expect(spots).toContainEqual({ ingredient: 'enzymes', within: null, name: 'Enzymes' });
    const keys = spots.map((s) => `${s.ingredient}/${s.within}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('what’s sent to be approved', () => {
  it('has the key the function works out from the same things', () => {
    const product = readProduct(lookup(), [rule({ scope: 'brand', scope_id: 'brand-1' })], kb)!;
    const rules = [
      { ingredient: 'enzymes', within: 'cheese', comesFrom: ['fermentation_additive'] },
    ];
    const evidence = {
      kind: 'manufacturer_statement' as const,
      date: '2026-10-20',
      photo: true,
      link: false,
      note: false,
      own: null,
    };
    const here = checkApproval(
      rules,
      evidence,
      approvalContext(product, kb, TODAY, { listChanged: false, existing: null }),
    );
    // As supabase/functions/admin-review/handler.ts builds it.
    const label = matchLabel(parseLabel(LIST), kb);
    const there = checkApproval(rules, evidence, {
      product: { barcode: BARCODE, brand: 'brand-1' },
      list: { text: LIST, fingerprint: labelFingerprint(LIST) },
      label,
      places: labelPlaces(label, kb),
      rules: [sourceRule(rule({ scope: 'brand', scope_id: 'brand-1' }))],
      kb,
      today: TODAY,
      listChanged: false,
      existing: null,
    });
    expect(here.problems).toEqual([]);
    expect(here.rules[0]!.related).toHaveLength(1);
    const list = { fingerprint: labelFingerprint(LIST) };
    // The database's column order, with more than the key needs.
    const theirs = { ...suggestion().evidence!, kind: null };
    const read = { id: theirs.id, file_path: 'a/b.jpg', link: null, note: null };
    expect(approvalKey(here, product.list, release.version, evidence, theirs)).toBe(
      approvalKey(there, list, release.version, evidence, read),
    );
  });
});

describe('names', () => {
  it('the claim as the shopper read it', () => {
    expect(claimAnswer(suggestion(), kb)!.text).not.toBe('');
    expect(claimAnswer(suggestion({ comes_from: null }), kb)).toBeNull();
    expect(claimAnswer(suggestion({ ingredient_id: 'gone' }), kb)).toBeNull();
  });

  it('diets and entries', () => {
    expect(presetName('vegan', 'default', kb)).toBe('Vegan');
    expect(presetName('jain', 'strict', kb)).toBe('Jain (Strict)');
    expect(entryName('whey', kb)).toBe('Whey');
    expect(entryName(null, kb)).toBeNull();
  });
});
