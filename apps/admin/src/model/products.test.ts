import { describe, expect, it } from 'vitest';
import {
  approvalKey,
  checkApproval,
  knowledgeBase as kb,
  labelFingerprint,
  labelPlaces,
  matchLabel,
  parseLabel,
} from '@isitfoods/engine';
import type { FoundProduct, Lookup, QueueItem, RuleRow } from '../api/types.ts';
import { printedBarcode } from './format.ts';
import {
  activeRulesFor,
  blankRules,
  claimTags,
  foundOnce,
  fromOpenFoodFacts,
  readSearch,
  waitingFor,
} from './products.ts';
import { approvalContext, readProduct } from './review.ts';

const BARCODE = '00012345678905';
const OTHER = '00098765432109';
const LIST = 'Wheat flour, cheese (milk, cultures, salt, enzymes), whey, natural flavors.';

const lookup: Lookup = {
  barcode: BARCODE,
  found: true,
  product: {
    name: 'Cheddar Crackers',
    brand: '[Brand]',
    size: '8 oz',
    claims: null,
    brand_id: null,
    product_line_id: null,
    manufacturer_id: null,
  },
  ingredients: {
    text: LIST,
    source: 'usda',
    source_date: '2026-10-22',
    fingerprint: labelFingerprint(LIST),
  },
  attribution: null,
};

const rule = (overrides: Partial<RuleRow> = {}): RuleRow => ({
  id: '30000000-0000-0000-0000-000000000001',
  scope: 'product',
  scope_id: BARCODE,
  market: 'US',
  product: null,
  ingredient_id: 'enzymes',
  within_ingredient_id: 'cheese',
  comes_from: ['fermentation_additive'],
  evidence_kind: 'manufacturer_statement',
  evidence_date: '2026-01-01',
  status: 'active',
  verified_at: '2026-01-02T00:00:00Z',
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  submission_id: null,
  labels: [],
  evidence: null,
  ...overrides,
});

const found = (overrides: Partial<FoundProduct> = {}): FoundProduct => ({
  barcode: BARCODE,
  name: 'Cheddar Crackers',
  brand: '[Brand]',
  size: null,
  source: 'usda',
  source_date: '2026-10-22',
  claims: null,
  ...overrides,
});

describe('readSearch', () => {
  it('takes a barcode as it’s printed, in the form it’s stored', () => {
    const stored = { kind: 'barcode', barcode: '00044000083779' };
    for (const typed of ['0 44000 08377 9', '044000083779', ' 0044000083779 ', '0-44000-08377-9']) {
      expect(readSearch(typed), typed).toEqual(stored);
    }
    // A UPC-E is its UPC-A.
    expect(readSearch('04252614')).toEqual(readSearch('042100005264'));
  });

  it('says when a barcode isn’t whole, rather than looking for it as a name', () => {
    for (const typed of ['044000083778', '04400008377', '000000000000', '123456789012345']) {
      expect(readSearch(typed), typed).toMatchObject({
        kind: 'problem',
        text: expect.stringContaining('Check its numbers'),
      });
    }
  });

  it('looks for anything else by name, from three characters', () => {
    expect(readSearch('  Cheddar crack ')).toEqual({ kind: 'name', text: 'Cheddar crack' });
    expect(readSearch('100 calorie')).toEqual({ kind: 'name', text: '100 calorie' });
    expect(readSearch('7up')).toEqual({ kind: 'name', text: '7up' });
    for (const typed of ['', '  ', 'ab', '12']) {
      expect(readSearch(typed), typed).toMatchObject({
        kind: 'problem',
        text: expect.stringContaining('three letters'),
      });
    }
  });
});

describe('what a search finds', () => {
  it('each product once, best first', () => {
    const rows = [
      found(),
      found({ barcode: OTHER }),
      found({ name: 'Crackers', source: 'open_food_facts' }),
    ];
    expect(foundOnce(rows).map((f) => [f.barcode, f.name])).toEqual([
      [BARCODE, 'Cheddar Crackers'],
      [OTHER, 'Cheddar Crackers'],
    ]);
    expect(foundOnce([])).toEqual([]);
  });

  it('credits Open Food Facts for its lists and its claims', () => {
    expect(fromOpenFoodFacts(found())).toBe(false);
    expect(fromOpenFoodFacts(found({ claims: [] }))).toBe(false);
    expect(fromOpenFoodFacts(found({ source: 'open_food_facts' }))).toBe(true);
    expect(fromOpenFoodFacts(found({ claims: ['organic'] }))).toBe(true);
  });

  it('says what tells look-alikes apart', () => {
    expect(claimTags(['gluten_free', 'no_added_sugar'])).toEqual(['Gluten free', 'No added sugar']);
    expect(claimTags(null)).toEqual([]);
    expect(printedBarcode('00044000083779')).toBe('0 44000 08377 9');
    expect(printedBarcode('05330503434565')).toBe('5 330503 434565');
    expect(printedBarcode('15330503434562')).toBe('15330503434562');
  });
});

describe('what’s already there for a product', () => {
  it('its own active rules', () => {
    const rows = [
      rule({ id: 'own' }),
      rule({ id: 'retired', status: 'retired' }),
      rule({ id: 'other', scope_id: OTHER }),
      rule({ id: 'brand', scope: 'brand' }),
    ];
    expect(activeRulesFor(rows, BARCODE).map((r) => r.id)).toEqual(['own']);
  });

  it('the suggestions that wait', () => {
    const item = (overrides: Partial<QueueItem>): QueueItem => ({
      id: 'one',
      status: 'pending',
      created_at: '',
      updated_at: '',
      barcode: BARCODE,
      product: null,
      ingredient_id: 'whey',
      comes_from: null,
      direction: null,
      ...overrides,
    });
    const queue = [
      item({ id: 'pending' }),
      item({ id: 'asked', status: 'needs_info' }),
      item({ id: 'decided', status: 'rejected' }),
      item({ id: 'other', barcode: OTHER }),
      item({ id: 'none', barcode: null }),
    ];
    expect(waitingFor(queue, BARCODE).map((s) => s.id)).toEqual(['pending', 'asked']);
  });
});

describe('a rule without a suggestion', () => {
  it('starts at the first open place without one of its own, with no source ticked', () => {
    const start = (rows: RuleRow[]) =>
      blankRules(readProduct(lookup, rows, kb)!).map((r) => {
        expect(r.comesFrom).toEqual([]);
        return `${r.ingredient}/${r.within ?? ''}`;
      });
    // The cheese is first, and its own list is what says where it's from.
    expect(start([])).toEqual(['enzymes/cheese']);
    const enzymes = rule();
    expect(start([enzymes])).toEqual(['whey/']);
    expect(start([{ ...enzymes, status: 'retired' }])).toEqual(['enzymes/cheese']);
    expect(start([{ ...enzymes, scope: 'brand', scope_id: 'brand-1' }])).toEqual([
      'enzymes/cheese',
    ]);
    const whey = rule({ id: 'whey', ingredient_id: 'whey', within_ingredient_id: null });
    const flavors = { ...whey, id: 'flavors', ingredient_id: 'natural_flavors' };
    expect(start([enzymes, whey, flavors])).toEqual(['cheese/']);
    const all = [enzymes, whey, flavors, { ...whey, id: 'cheese', ingredient_id: 'cheese' }];
    expect(start(all)).toEqual(['cheese/']);
  });

  it('has none to start with when nothing on the list can come from several places', () => {
    const text = 'Salt.';
    const salt = { ...lookup, ingredients: { ...lookup.ingredients!, text } };
    expect(blankRules(readProduct(salt, [], kb)!)).toEqual([]);
  });

  it('is sent with the key the function works out from the same things', () => {
    const product = readProduct(lookup, [], kb)!;
    const rules = [
      { ingredient: 'enzymes', within: 'cheese', comesFrom: ['fermentation_additive'] },
    ];
    const evidence = {
      kind: 'manufacturer_statement' as const,
      date: '2026-10-20',
      photo: false,
      link: false,
      note: false,
      own: { link: 'https://example.com/faq', note: '' },
    };
    const today = '2026-11-24';
    const here = checkApproval(
      rules,
      evidence,
      approvalContext(product, kb, today, { listChanged: false, existing: null }),
    );
    // As supabase/functions/admin-review/handler.ts builds it.
    const label = matchLabel(parseLabel(LIST), kb);
    const list = { text: LIST, fingerprint: labelFingerprint(LIST) };
    const there = checkApproval(rules, evidence, {
      product: { barcode: BARCODE },
      list,
      label,
      places: labelPlaces(label, kb),
      rules: [],
      kb,
      today,
      listChanged: false,
      existing: null,
    });
    expect(here.problems).toEqual([]);
    expect(approvalKey(here, product.list, 'r1', evidence, null, product.product.barcode)).toBe(
      approvalKey(there, list, 'r1', evidence, null, BARCODE),
    );
  });
});
