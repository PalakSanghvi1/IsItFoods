import { describe, expect, it } from 'vitest';
import { buildRelease, knowledgeBase as kb, labelFingerprint } from '@isitfoods/engine';
import { engineSources } from '../../engine-sources.ts';
import type { BrandRuleNewsPage, ProductFacts } from '../api/types.ts';
import { BRAND, CHEESE, product, ruleRow, SALSA } from './brand-fixtures.ts';
import { isWaiting, judgedWith, newsKey, newsLines, readNews } from './brand-news.ts';
import { judgeContext, storedRule } from './brand-rule.ts';

const TODAY = '2026-12-17';
const RELEASE = buildRelease(kb, []);
const NEW_LIST = `${CHEESE} Annatto.`;
const ANIMAL = 'Pasteurized milk, cheese cultures, salt, enzymes (animal).';
const code = (n: number) => `0009999000${String(n).padStart(4, '0')}`;
const mine = { brand_rule_id: BRAND.id, added_by: 'approved' } as const;
const RULES = [
  ruleRow('cheddar', code(1), { ...mine, now: NEW_LIST }),
  ruleRow('gouda', code(2), mine),
  ruleRow('swiss', code(3), mine),
  ruleRow('hand', code(14)),
];
const brand = {
  ...BRAND,
  exceptions: [
    { id: 'x', barcode: null, words: 'reserve', why: 'evidence', note: 'Named.' } as const,
  ].map((x) => ({ ...x, added_at: '', product: null })),
};

const member = (id: string, facts: ProductFacts): BrandRuleNewsPage['members'][number] => ({
  rule_id: id,
  added_by: 'approved',
  checked_at: '2026-12-02T00:00:00Z',
  checked_fingerprint: labelFingerprint(CHEESE),
  checked_text: CHEESE,
  facts_key: `facts of ${id}`,
  facts,
});
const page = (overrides: Partial<BrandRuleNewsPage>): BrandRuleNewsPage => ({
  products: [],
  members: [],
  put_away: 0,
  next: null,
  ...overrides,
});

/** Reads these pages as the page does, with a pause after every product. */
async function read(pages: BrandRuleNewsPage[], { row = brand, rules = RULES } = {}) {
  let asked = 0;
  let clock = 0;
  const after: (string | null)[] = [];
  const answer = await readNews(
    storedRule(row),
    judgeContext(rules, row.id, RELEASE, TODAY),
    async (from) => {
      after.push(from);
      return pages[asked++]!;
    },
    { pause: async () => {}, now: () => (clock += 100), stopped: () => false },
  );
  return { ...answer, after };
}

describe('a brand rule’s news', () => {
  it('is what it could cover, what it can’t and why, and what hasn’t the ingredient', async () => {
    const { news, notAtSpot, after } = await read([
      page({
        products: [product(code(10), 'Colby'), product(code(11), 'Salsa', { text: SALSA })],
        next: code(11),
      }),
      page({
        products: [
          // The label says otherwise, so the engine refuses it.
          product(code(12), 'Asiago', { text: ANIMAL }),
          // The database leaves exceptions by words to the engine.
          product(code(13), 'Reserve Cheddar'),
          // It has a rule of its own for the enzymes.
          product(code(14), 'Havarti'),
        ],
        put_away: 4,
      }),
    ]);
    expect(after).toEqual([null, code(11)]);
    expect(news.products.map((p) => p.title)).toEqual([
      '[Brand] · Colby',
      '[Brand] · Asiago',
      '[Brand] · Havarti',
    ]);
    expect(news).toMatchObject({ ready: 1, members: [], putAway: 4 });
    expect(notAtSpot).toEqual([{ barcode: code(11), fingerprint: labelFingerprint(SALSA) }]);
    expect(isWaiting(news)).toBe(true);
    expect(newsLines(news, storedRule(brand).rule)).toEqual(['Could cover 1 new product']);
  });

  it('is nothing to look at when the engine can cover none', async () => {
    const { news } = await read([
      page({ products: [product(code(12), 'Asiago', { text: ANIMAL })], put_away: 2 }),
    ]);
    // Its card under the rules still says why it can't.
    expect(news).toMatchObject({ ready: 0, putAway: 2 });
    expect(news.products).toHaveLength(1);
    expect(isWaiting(news)).toBe(false);
    expect(isWaiting(null)).toBe(false);
  });

  it('is its products whose list changed, or that aren’t the brand’s any more', async () => {
    const { news } = await read([
      page({
        members: [
          member('cheddar', product(code(1), 'Cheddar', { text: NEW_LIST })),
          member('gouda', product(code(2), 'Gouda', { brand_owner: 'Somebody Else' })),
          // "Reserved" only looks like the exception's word to the database.
          member('swiss', product(code(3), 'Reserved Swiss')),
        ],
      }),
    ]);
    expect(news.members.map((m) => [m.rule_id, m.facts_key])).toEqual([
      ['cheddar', 'facts of cheddar'],
      ['gouda', 'facts of gouda'],
    ]);
    expect(isWaiting(news)).toBe(true);
    expect(newsLines(news, storedRule(brand).rule)).toEqual([
      '1 product’s list changed',
      '1 product it wouldn’t take in any more',
    ]);
  });

  it('keeps a product whose list is gone until it’s retired', async () => {
    const { news } = await read([
      page({ members: [member('gouda', product(code(2), 'Gouda', { text: null }))] }),
    ]);
    expect(news.members).toHaveLength(1);
  });

  it('counts several of each', async () => {
    const { news } = await read([
      page({
        products: [product(code(10), 'Colby'), product(code(15), 'Feta')],
        members: ['cheddar', 'gouda'].map((id, i) =>
          member(id, product(code(i + 1), id, { text: NEW_LIST })),
        ),
      }),
    ]);
    expect(newsLines(news, storedRule(brand).rule)).toEqual([
      'Could cover 2 new products',
      '2 products’ lists changed',
    ]);
  });
});

describe('when a brand rule’s news is read again', () => {
  const key = newsKey(brand, RULES, 'kb');

  it('is when something it rests on changes', () => {
    const { exceptions } = brand;
    expect(newsKey({ ...brand, exceptions: [] }, RULES, 'kb')).not.toBe(key);
    expect(newsKey({ ...brand, brand_owners: [] }, RULES, 'kb')).not.toBe(key);
    expect(newsKey(brand, RULES.slice(1), 'kb')).not.toBe(key);
    expect(newsKey(brand, RULES, 'another')).not.toBe(key);
    // One of its products has another list now.
    const changed = RULES.map((r) =>
      r.id === 'gouda' ? ruleRow('gouda', code(2), { ...mine, now: NEW_LIST }) : r,
    );
    expect(newsKey(brand, changed, 'kb')).not.toBe(key);
    expect(newsKey({ ...brand, exceptions: [...exceptions] }, [...RULES].reverse(), 'kb')).toBe(
      key,
    );
  });

  it('isn’t for another ingredient’s rules, or a retired one', () => {
    const others = [
      ruleRow('whey', code(1), { ingredient_id: 'whey' }),
      ruleRow('old', code(5), { status: 'retired' }),
    ];
    expect(newsKey(brand, [...RULES, ...others], 'kb')).toBe(key);
  });
});

describe('what a product without the ingredient was judged with', () => {
  it('changes with the ingredient database, and with the engine that read its list', () => {
    const now = judgedWith(kb, 'engine');
    expect(judgedWith(structuredClone(kb), 'engine')).toBe(now);
    expect(judgedWith(kb, 'another engine')).not.toBe(now);
    expect(judgedWith({ ...kb, qualifiers: kb.qualifiers.slice(1) }, 'engine')).not.toBe(now);
  });

  it('has the engine’s source as the page is built with it', () => {
    expect(engineSources()).toMatch(/^[0-9a-f]{16}$/);
    expect(engineSources()).toBe(engineSources());
  });
});
