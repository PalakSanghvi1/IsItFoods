/**
 * A brand rule can have thousands of products, each with a rule. Checking every one of them again for
 * each product would hold the page up, so it's done once for all the products on the page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRelease, knowledgeBase as kb } from '@isitfoods/engine';
import { validateRules } from '../../../../packages/engine/src/rules/rules.ts';
import type { BrandRuleMember, RuleRow } from '../api/types.ts';
import { memberViews, readMemberRow } from './brand-cards.ts';
import { BRAND, CHEESE, product, ruleRow } from './brand-fixtures.ts';
import { judgeContext, judgeProduct, readProducts, storedRule } from './brand-rule.ts';

vi.mock('../../../../packages/engine/src/rules/rules.ts', async (original) => {
  const real = await original<typeof import('../../../../packages/engine/src/rules/rules.ts')>();
  return { ...real, validateRules: vi.fn(real.validateRules) };
});

const TODAY = '2026-12-15';
const RELEASE = buildRelease(kb, []);
const code = (n: number) => `0009990${String(n).padStart(7, '0')}`;
const OTHERS = Array.from({ length: 1000 }, (_, i) => ruleRow(`other-${i}`, code(5000 + i)));
const BROKEN = ruleRow('broken', code(9000), { comes_from: ['no_such_source'] });

/** How many rules the engine has checked since the test started, over all its calls. */
const checked = () =>
  vi.mocked(validateRules).mock.calls.reduce((sum, [rules]) => sum + rules.length, 0);
beforeEach(() => {
  vi.mocked(validateRules).mockClear();
});

describe('the active rules are checked once, not once a product', () => {
  const judge = (count: number, rules: RuleRow[]) => {
    const products = Array.from({ length: count }, (_, i) => product(code(i), `Cheese ${i}`));
    const context = judgeContext(rules, null, RELEASE, TODAY);
    return readProducts(products, kb).map((p) => judgeProduct(p, storedRule(BRAND), context));
  };

  it('writing a brand rule', () => {
    const judged = judge(20, OTHERS);
    expect(judged.every((j) => j.state === 'ready')).toBe(true);
    // The others once, and for each product only its own new rule.
    expect(checked()).toBe(OTHERS.length + 20);
    // And each is as it's judged without the others' rules.
    expect(judged).toEqual(judge(20, []));
  });

  it('on a brand rule’s card, for the products whose list changed', () => {
    const now = `${CHEESE} Annatto.`;
    const codes = Array.from({ length: 20 }, (_, i) => code(i));
    const members = codes.map(
      (barcode, i) =>
        ({
          rule_id: `member-${i}`,
          added_by: 'approved',
          checked_at: '2026-12-02T00:00:00Z',
          checked_text: CHEESE,
          checked_fingerprint: 'v2:before',
          facts: product(barcode, `Cheese ${i}`, { text: now }),
        }) satisfies BrandRuleMember,
    );
    const own = codes.map((barcode, i) =>
      ruleRow(`member-${i}`, barcode, { brand_rule_id: BRAND.id, added_by: 'approved', now }),
    );
    const views = (rules: RuleRow[]) =>
      memberViews(
        members.map((m) => readMemberRow(m, kb)),
        BRAND,
        rules,
        RELEASE,
        TODAY,
      );
    const all = views([...OTHERS, ...own]);
    expect(all.every((m) => m.recheck?.problems.length === 0)).toBe(true);
    expect(checked()).toBe(OTHERS.length + own.length + 20);
    expect(all).toEqual(views(own));
  });

  it('but a rule that isn’t valid is still said, for each product', () => {
    for (const j of judge(2, [...OTHERS, BROKEN])) {
      expect(j.state).toBe('refused');
      expect(j.reason).toContain('no_such_source');
    }
  });
});
