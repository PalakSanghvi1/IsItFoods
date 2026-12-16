import { describe, expect, it } from 'vitest';
import { buildRelease, knowledgeBase as kb } from '@isitfoods/engine';
import type { BrandRuleMember, LabelChanges, Recheck } from '../api/types.ts';
import {
  countsOf,
  coveredLine,
  memberViews,
  namedBy,
  productRules,
  readMemberRow,
  waitingKey,
  withoutItsRule,
} from './brand-cards.ts';
import { BRAND, CHEESE, product, ruleRow } from './brand-fixtures.ts';
import { labelChangesCount, splitRechecks } from './label-changes.ts';
import { brandChangesLine, byBrandRule } from './publication.ts';

const TODAY = '2026-12-15';
const RELEASE = buildRelease(kb, []);
const NEW_LIST = `${CHEESE} Annatto.`;
const mine = { brand_rule_id: BRAND.id, added_by: 'approved' } as const;

const RULES = [
  ruleRow('cheddar', '00099999000016', mine),
  ruleRow('gouda', '00099999000023', { ...mine, now: NEW_LIST }),
  ruleRow('swiss', '00099999000030', { ...mine, added_by: 'automatic' }),
  ruleRow('old', '00099999000047', { ...mine, status: 'retired' }),
  ruleRow('draft', '00099999000054', { ...mine, status: 'draft' }),
  ruleRow('hand', '00099999000061'),
];

const member = (id: string, name: string, text = CHEESE): BrandRuleMember => {
  const row = RULES.find((r) => r.id === id)!;
  return {
    rule_id: id,
    added_by: row.added_by!,
    checked_at: '2026-12-02T00:00:00Z',
    checked_fingerprint: row.labels[0]!.fingerprint,
    checked_text: CHEESE,
    facts: product(row.scope_id, name, { text }),
  };
};
const MEMBERS = [
  member('cheddar', 'Cheddar'),
  member('gouda', 'Gouda', NEW_LIST),
  member('swiss', 'Swiss'),
];
const views = (brand = BRAND, members = MEMBERS) =>
  memberViews(
    members.map((m) => readMemberRow(m, kb)),
    brand,
    RULES,
    RELEASE,
    TODAY,
  );

describe('a brand rule’s card', () => {
  it('counts its products, those that changed, and what isn’t approved', () => {
    const counts = countsOf(BRAND.id, RULES);
    expect(counts).toEqual({
      members: 3,
      covered: 2,
      automatic: 1,
      changed: 1,
      drafts: 1,
      retired: 1,
    });
    expect(coveredLine(counts)).toBe('2 products (1 covered automatically)');
    expect(coveredLine({ ...counts, covered: 1, automatic: 0 })).toBe('1 product');
  });

  it('counts again what it could cover when an exception, a rule for the ingredient or the database changes', () => {
    const key = waitingKey(BRAND, RULES, 'kb');
    const exception = { id: 'x', barcode: null, words: 'reserve' } as (typeof BRAND.exceptions)[0];
    expect(waitingKey(BRAND, [...RULES].reverse(), 'kb')).toBe(key);
    expect(waitingKey({ ...BRAND, exceptions: [exception] }, RULES, 'kb')).not.toBe(key);
    expect(waitingKey(BRAND, RULES.slice(1), 'kb')).not.toBe(key);
    expect(waitingKey(BRAND, RULES, 'a newer one')).not.toBe(key);
  });

  it('keeps its products’ rules off the list of product rules', () => {
    expect(productRules(RULES).map((r) => r.id)).toEqual(['hand']);
  });

  it('lists its products, those whose list changed first, with what checking them says', () => {
    const all = views();
    expect(all.map((m) => m.ruleId)).toEqual(['gouda', 'cheddar', 'swiss']);
    expect(all[0]).toMatchObject({
      changed: true,
      notTakenIn: null,
      recheck: {
        problems: [],
        changes: ['Vegetarian, Jain (Standard) and Jain (Strict): Yes (was Can’t confirm)'],
      },
    });
    expect(all[0]!.recheck!.key).toMatch(/^[0-9a-f]{16}$/);
    expect(all[1]).toMatchObject({ changed: false, recheck: null });
  });

  it('doesn’t list one that’s been retired since they were loaded', () => {
    const rules = RULES.map((r) => (r.id === 'gouda' ? { ...r, status: 'retired' as const } : r));
    const rows = MEMBERS.map((m) => readMemberRow(m, kb));
    const now = memberViews(rows, BRAND, rules, RELEASE, TODAY);
    expect(now.map((m) => m.ruleId)).toEqual(['cheddar', 'swiss']);
  });

  it('says which other rules one’s would meet, before it’s checked again', () => {
    const line = '00000000-0000-4000-8000-000000000001';
    const gouda = member('gouda', 'Gouda', NEW_LIST);
    gouda.facts.product.product_line_id = line;
    const broader = ruleRow('line', line, { scope: 'product_line', comes_from: ['slaughter'] });
    const [seen] = memberViews(
      [readMemberRow(gouda, kb)],
      BRAND,
      [...RULES, broader],
      RELEASE,
      TODAY,
    );
    expect(seen!.recheck!.related).toEqual([
      expect.stringContaining(
        'It would take over, for this product, from a rule for this product line',
      ),
    ]);
  });

  it('says when it wouldn’t take one in any more, which can’t be checked again', () => {
    const now = { ...BRAND, brand_owners: ['[other maker]'] };
    const gouda = (all: ReturnType<typeof views>) => all.find((m) => m.ruleId === 'gouda');
    expect(gouda(views())!.recheck).not.toBeNull();
    expect(gouda(views(now))).toMatchObject({
      changed: true,
      notTakenIn: 'Its maker isn’t one you ticked.',
      recheck: null,
    });
  });

  it('says what one’s answers go back to without it', () => {
    const [gouda, cheddar] = views();
    expect(withoutItsRule(cheddar!, RULES, RELEASE)).toEqual([
      'Vegetarian, Jain (Standard) and Jain (Strict): Can’t confirm (was Yes)',
    ]);
    // It doesn't count now, so nothing changes.
    expect(withoutItsRule(gouda!, RULES, RELEASE)).toEqual([]);
  });

  it('finds the products an exception names', () => {
    const named = (sent: Parameters<typeof namedBy>[0]) =>
      namedBy(sent, views()).map((m) => m.ruleId);
    const because = { why: 'evidence', note: 'Named.' } as const;
    expect(named({ words: 'swiss', ...because })).toEqual(['swiss']);
    expect(named({ barcode: '00099999000016', ...because })).toEqual(['cheddar']);
    expect(named({ words: 'reserve', ...because })).toEqual([]);
  });
});

describe('a brand rule’s products elsewhere on the page', () => {
  it('are one line under Publish to phones', () => {
    const { brands, others } = byBrandRule(
      { toAdd: ['cheddar', 'gouda', 'hand'], toChange: ['swiss'], toRemove: ['old', 'gone'] },
      RULES,
    );
    expect(others).toEqual({ toAdd: ['hand'], toChange: [], toRemove: ['gone'] });
    expect(brands).toEqual([
      {
        brandRuleId: BRAND.id,
        toAdd: ['cheddar', 'gouda'],
        toChange: ['swiss'],
        toRemove: ['old'],
      },
    ]);
    expect(brandChangesLine(brands[0]!)).toBe('2 products more, 1 checked again, 1 fewer');
    expect(brandChangesLine({ toAdd: [], toChange: [], toRemove: ['old'] })).toBe(
      '1 product fewer',
    );
  });

  it('are one thing to look at under Label changes', () => {
    const recheck = (id: string) => ({ rule_id: id }) as Recheck;
    const rechecks = [recheck('gouda'), recheck('hand'), recheck('cheddar')];
    expect(splitRechecks(rechecks, RULES)).toEqual({
      own: [recheck('hand')],
      brands: [{ brandRuleId: BRAND.id, products: 2 }],
    });
    const changes: LabelChanges = { rechecks, photos: [] };
    expect(labelChangesCount(changes, RULES)).toBe(2);
  });
});
