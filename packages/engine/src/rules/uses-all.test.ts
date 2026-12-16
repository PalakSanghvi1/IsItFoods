/**
 * A confirmed mix (build plan step 5.7): the maker says it uses several sources for an ingredient and
 * doesn't say which product has which. Asking again won't settle it, so it's No for a diet that avoids
 * one of them (decided by the owner on 2026-12-16). A rule that only leaves several sources open stays
 * Can't confirm.
 */
import { describe, expect, it } from 'vitest';
import { judgeLabel, type DietChoice } from '../judge/judge-label';
import type { EntryReason } from '../judge/reasons';
import { claimDirection, sourceVerdict } from '../judge/sources';
import { expectExplained } from '../judge/testing';
import { knowledgeBase as kb } from '../knowledge-base';
import { matchLabel } from '../matcher/match-label';
import { parseLabel } from '../parser/parse-label';
import { buildRelease, readRelease } from '../release/release';
import {
  checkApproval,
  type ApprovalContext,
  type ApprovalEvidence,
  type ApprovalRule,
} from '../review/approval';
import { checkMember, readMember, recheckMember, type BrandEvidence } from '../review/members';
import { labelPlaces } from '../review/places';
import { namesFrom } from '../review/text';
import { brandRuleProblems, type BrandRule } from './brand';
import { labelFingerprint } from './fingerprint';
import { rulesForProduct, saysTheSame, validateRules, type SourceRule } from './rules';

const VEGETARIAN: DietChoice = { diet: 'vegetarian' };
const JAIN: DietChoice = { diet: 'jain', preset: 'standard' };
const BARCODE = '00012345678905';
const TODAY = '2026-12-16';
// Nothing else on it is open, for a vegetarian.
const CHEESE = 'Cheddar cheese (cultured milk, salt, enzymes), salt, enzymes.';
const MIX = ['slaughter', 'fermentation_additive'];

/** A rule that names several sources nobody has ruled out, as rules did before this one. */
function open(overrides: Partial<SourceRule> = {}, text = CHEESE): SourceRule {
  return {
    id: 'open',
    scope: 'product',
    scopeId: BARCODE,
    market: 'US',
    ingredient: 'enzymes',
    comesFrom: MIX,
    verifiedLabels: [{ product: BARCODE, fingerprint: labelFingerprint(text) }],
    evidence: { kind: 'manufacturer_statement', date: '2026-12-01' },
    ...overrides,
  };
}

/** One that says the maker uses them all. */
function rule(overrides: Partial<SourceRule> = {}, text = CHEESE): SourceRule {
  return { ...open({ id: 'mix', ...overrides }, text), usesAll: true };
}

const read = (text: string) => matchLabel(parseLabel(text), kb);

function judge(rules: SourceRule[], choice = VEGETARIAN, text = CHEESE) {
  const product = { barcode: BARCODE, brand: 'brand-1' };
  const mine = rulesForProduct(rules, product, labelFingerprint(text));
  return expectExplained(judgeLabel(read(text), choice, mine, kb));
}

const enzymes = (rules: SourceRule[], choice = VEGETARIAN, text = CHEESE) =>
  judge(rules, choice, text).ingredients.at(-1)!;

describe('a maker that uses several sources', () => {
  it('is No for a diet that avoids one of them, where leaving them open is Can’t confirm', () => {
    expect(judge([]).verdict).toBe('cant_confirm');
    expect(judge([open()]).verdict).toBe('cant_confirm');
    expect(judge([rule()]).verdict).toBe('no');
    expect(judge([rule()], JAIN).verdict).toBe('no');
  });

  it('is Yes for a diet that allows them all', () => {
    const fine = rule({ comesFrom: ['plant', 'fermentation_additive'] });
    expect(judge([fine]).verdict).toBe('yes');
  });

  it('explains the No with what’s avoided, what would fit, and the rule', () => {
    const reason = enzymes([rule()]).reasons[0] as EntryReason;
    expect(reason).toMatchObject({
      kind: 'may_come_from',
      verdict: 'no',
      categories: [{ id: 'slaughter' }],
      fittingSources: [{ id: 'fermentation_additive' }],
      rules: [{ id: 'mix', usesAll: true }],
    });
    const left = enzymes([open()]).reasons[0] as EntryReason;
    expect(left.rules![0]).not.toHaveProperty('usesAll');
    expect(enzymes([open()]).matches[0]).not.toHaveProperty('usesAll');
  });

  it('gives way to the shopper’s own overrides', () => {
    expect(judge([rule()], { ...VEGETARIAN, categories: { slaughter: 'allow' } }).verdict).toBe(
      'yes',
    );
    expect(judge([rule()], { ...VEGETARIAN, ingredients: { enzymes: 'allow' } }).verdict).toBe(
      'yes',
    );
  });

  it('gives way to the label’s own words', () => {
    const text = 'Milk, salt, enzymes (microbial).';
    const settled = enzymes([rule({}, text)], VEGETARIAN, text);
    expect(settled.verdict).toBe('yes');
    expect(settled.matches[0]!.mayComeFrom).toEqual(['fermentation_additive']);
    // Also where the list lost a comma, or has periods for commas.
    for (const run of [
      'Milk, vinegar, salt enzymes (non-animal).',
      'Cheddar cheese [cultured milk. salt. enzymes (non-animal)].',
    ]) {
      expect([run, judge([rule({}, run)], VEGETARIAN, run).verdict]).toEqual([run, 'yes']);
    }
    const bare = 'Milk, vinegar, salt enzymes.';
    expect(judge([rule({}, bare)], VEGETARIAN, bare).verdict).toBe('no');
  });

  it('stays open when the label names none of them, as the label and the rule disagree', () => {
    const text = 'Milk, salt, enzymes (animal).';
    const plants = rule({ comesFrom: ['plant', 'fermentation_additive'] }, text);
    const unclear = enzymes([plants], VEGETARIAN, text);
    expect(unclear.verdict).toBe('cant_confirm');
    expect(unclear.matches[0]).toMatchObject({ ruleDisagrees: true });
    expect(unclear.matches[0]).not.toHaveProperty('usesAll');
  });

  it('gives way to the allergen statement, which can rule one of them out', () => {
    const flavor = (text: string) =>
      judge(
        [rule({ ingredient: 'natural_flavors', comesFrom: ['plant', 'dairy'] }, text)],
        { diet: 'vegan' },
        text,
      ).verdict;
    expect(flavor('Water, natural flavors.')).toBe('no');
    expect(flavor('Water, natural flavors. Contains: Soy.')).toBe('yes');
  });

  it('takes every rule that counts: one that leaves it open keeps it open', () => {
    expect(judge([rule(), rule({ id: 'again' })]).verdict).toBe('no');
    expect(judge([rule(), open()]).verdict).toBe('cant_confirm');
  });

  it('loses to a more specific rule, and stops counting when the list changes', () => {
    const brand = rule({ scope: 'brand', scopeId: 'brand-1' });
    const microbial = open({ id: 'product', comesFrom: ['fermentation_additive'] });
    expect(judge([brand]).verdict).toBe('no');
    expect(judge([brand, microbial]).verdict).toBe('yes');
    const changed = CHEESE.replace('salt, enzymes.', 'salt, annatto, enzymes.');
    expect(judge([rule()], VEGETARIAN, changed).verdict).toBe('cant_confirm');
  });

  it('counts alongside the list of the food it’s about', () => {
    const text = 'Cheese (milk, salt, microbial enzymes), salt.';
    const cheese = (r: SourceRule) => judge([r], VEGETARIAN, text).verdict;
    expect(judge([], VEGETARIAN, text).verdict).toBe('yes');
    expect(cheese(rule({ ingredient: 'cheese' }, text))).toBe('no');
    expect(cheese(open({ ingredient: 'cheese' }, text))).toBe('cant_confirm');
  });

  it('is never less strict than leaving the same sources open, for any ingredient or diet', () => {
    const strictness = { yes: 0, cant_confirm: 1, no: 2 };
    for (const entry of kb.ingredients) {
      const sources = entry.mayComeFrom ?? [];
      for (const diet of kb.diets) {
        const excluded = new Set([...diet.excluded, ...diet.settings.flatMap((s) => s.categories)]);
        for (let i = 0; i < sources.length; i++) {
          for (let j = i + 1; j < sources.length; j++) {
            const pair = [sources[i]!, sources[j]!];
            const left = sourceVerdict(entry.alwaysContains ?? [], pair, excluded);
            const all = sourceVerdict(entry.alwaysContains ?? [], pair, excluded, true);
            expect(strictness[all]).toBeGreaterThanOrEqual(strictness[left]);
            // It only ever turns a Can't confirm into a No.
            if (left !== 'cant_confirm') expect(all).toBe(left);
            else expect(all).toBe('no');
          }
        }
      }
    }
  });
});

describe('validateRules, for a maker that uses several sources', () => {
  it('takes two sources or more, on the maker’s word', () => {
    expect(validateRules([rule()], kb)).toEqual([]);
    expect(validateRules([rule({ comesFrom: ['slaughter'] })], kb)).toEqual([
      expect.stringContaining('names only one'),
    ]);
    expect(validateRules([rule({ comesFrom: ['slaughter', 'slaughter'] })], kb)).toEqual([
      expect.stringContaining('names only one'),
    ]);
    for (const kind of ['certification', 'label_qualifier', 'community_report'] as const) {
      expect(validateRules([rule({ evidence: { kind, date: '2026-12-01' } })], kb)).toEqual([
        expect.stringContaining('only the maker'),
      ]);
    }
  });

  it('is true or left out, so the same rule is always written the same way', () => {
    const off = { ...rule(), usesAll: false } as unknown as SourceRule;
    expect(validateRules([off], kb)).toEqual([expect.stringContaining('true or left out')]);
  });

  it('finds it and a rule that leaves the same sources open disagreeing', () => {
    expect(validateRules([rule(), open()], kb)).toEqual([expect.stringContaining('disagree')]);
    expect(validateRules([rule(), rule({ id: 'b', comesFrom: [...MIX].reverse() })], kb)).toEqual(
      [],
    );
    expect(saysTheSame(rule(), open())).toBe(false);
  });
});

describe('claimDirection, for a maker that uses several sources', () => {
  const entry = kb.ingredients.find((i) => i.id === 'enzymes')!;
  const mix = { comesFrom: MIX, usesAll: true };

  it('can only be stricter than the database', () => {
    expect(claimDirection(entry, mix, kb.diets)).toEqual({
      safer: [],
      stricter: expect.arrayContaining(['vegetarian', 'vegan', 'jain']),
    });
  });

  it('is what another claim is compared with, so leaving the sources open would be safer', () => {
    const left = { comesFrom: MIX };
    expect(claimDirection(entry, left, kb.diets, [left]).safer).toEqual([]);
    expect(claimDirection(entry, left, kb.diets, [mix]).safer).toContain('vegetarian');
    // The two aren't taken for the same thing said twice, whichever comes first.
    expect(claimDirection(entry, left, kb.diets, [left, mix]).safer).toContain('vegetarian');
  });
});

describe('approving one', () => {
  /** The same sources, only left open. */
  const LEFT: ApprovalRule = { ingredient: 'enzymes', within: null, comesFrom: MIX };
  const SAID: ApprovalRule = { ...LEFT, usesAll: true };
  const REPLY: ApprovalEvidence = {
    kind: 'manufacturer_statement',
    date: '2026-12-01',
    photo: false,
    link: false,
    note: false,
    own: { link: '', note: 'Their reply: some animal, some microbial, and they can’t say which.' },
  };
  const context = (overrides: Partial<ApprovalContext> = {}): ApprovalContext => ({
    product: { barcode: BARCODE },
    list: { text: CHEESE, fingerprint: labelFingerprint(CHEESE) },
    label: read(CHEESE),
    places: labelPlaces(read(CHEESE), kb),
    rules: [],
    kb,
    today: TODAY,
    listChanged: false,
    existing: null,
    ...overrides,
  });
  const vegetarian = (check: ReturnType<typeof checkApproval>) =>
    check.effects.find((e) => e.diet === 'vegetarian');

  it('says what it does, and what it makes of the product', () => {
    const check = checkApproval([SAID], REPLY, context());
    expect(check.problems).toEqual([]);
    expect(check.rules[0]!.rule).toEqual(SAID);
    expect(check.rules[0]!.direction).toBe('stricter');
    expect(check.needsConfirmedEvidence).toBe(false);
    expect(vegetarian(check)).toMatchObject({ before: 'cant_confirm', after: 'no' });
    expect(check.rules[0]!.statement).toBe(
      'The enzymes come from meat, fish & slaughter by-products; and purified additives made by ' +
        'fermentation (the maker uses all of these and doesn’t say which). Nothing from other ' +
        'plants. It’s a No for any diet that avoids one of them. On the list: “enzymes” in ' +
        '“Cheddar cheese” and “enzymes”.',
    );
  });

  it('isn’t the rule that leaves the same sources open', () => {
    const check = checkApproval([LEFT], REPLY, context());
    expect(check.rules[0]!.rule).not.toHaveProperty('usesAll');
    expect(vegetarian(check)).toMatchObject({ before: 'cant_confirm', after: 'cant_confirm' });
  });

  it('can name every source there is, which says something here', () => {
    const entry = kb.ingredients.find((i) => i.id === 'enzymes')!;
    const comesFrom = entry.mayComeFrom!;
    const check = checkApproval([{ ...SAID, comesFrom }], REPLY, context());
    expect(check.problems).toEqual([]);
    expect(check.rules[0]!.statement).not.toContain('Nothing from');
    expect(checkApproval([{ ...LEFT, comesFrom }], REPLY, context()).problems).toContainEqual(
      expect.stringContaining('would say nothing'),
    );
  });

  it('takes the maker’s own word, and at least two sources', () => {
    expect(
      checkApproval([{ ...SAID, comesFrom: ['slaughter'] }], REPLY, context()).problems,
    ).toEqual([expect.stringContaining('at least two')]);
    expect(
      checkApproval([SAID], { ...REPLY, kind: 'certification' }, context()).problems,
    ).toContain('Only a statement from the maker can say it uses all of these.');
  });

  it('keeps what it says when it’s checked again', () => {
    const was = rule({ verifiedLabels: [{ product: BARCODE, fingerprint: 'v2:old' }] });
    const check = checkApproval([SAID], REPLY, context({ existing: was, listChanged: true }));
    expect(check.problems).toEqual([]);
    expect(vegetarian(check)).toMatchObject({ before: 'cant_confirm', after: 'no' });
  });

  it('says which kind a rule it meets is', () => {
    const brand = rule({ id: 'brand', scope: 'brand', scopeId: 'b' });
    const product = { barcode: BARCODE, brand: 'b' };
    const [met] = checkApproval([LEFT], REPLY, context({ rules: [brand], product })).rules[0]!
      .related;
    expect(met).toMatchObject({ kind: 'overrides' });
    expect(met!.text).toContain('the maker uses all of these and doesn’t say which');
    const [agrees] = checkApproval([SAID], REPLY, context({ rules: [brand], product })).rules[0]!
      .related;
    expect(agrees).toMatchObject({ kind: 'agrees' });
  });
});

describe('a brand rule that says it', () => {
  /** The same sources, only left open. */
  const LEFT: BrandRule = {
    brandTexts: ['brand'],
    brandOwners: [],
    market: 'US',
    ingredient: 'enzymes',
    comesFrom: MIX,
    evidence: { kind: 'manufacturer_statement', date: '2026-12-01' },
    exceptions: [],
  };
  const RULE: BrandRule = { ...LEFT, usesAll: true };
  const EVIDENCE: BrandEvidence = {
    kind: 'manufacturer_statement',
    date: '2026-12-01',
    link: null,
    note: 'Their reply: some animal, some microbial, and they can’t say which.',
  };
  const product = (text = CHEESE) =>
    readMember(
      {
        facts: { barcode: BARCODE, name: 'Slices', brandName: 'BRAND' },
        product: { barcode: BARCODE },
        list: { text, fingerprint: labelFingerprint(text) },
      },
      kb,
    );
  const context = { rules: [], members: new Set<string>(), kb, release: 'r1', today: TODAY };

  it('makes each of its products say it', () => {
    const result = checkMember(RULE, EVIDENCE, product(), context);
    if (result.state !== 'ready') throw new Error(JSON.stringify(result));
    expect(result.check.rules[0]!.rule).toMatchObject({ comesFrom: MIX, usesAll: true });
    expect(result.check.effects.find((e) => e.diet === 'vegetarian')!.after).toBe('no');
    // What the owner confirmed is another thing than the same sources left open.
    const other = checkMember(LEFT, EVIDENCE, product(), context);
    expect(other.state).toBe('ready');
    expect(other.state === 'ready' && other.key).not.toBe(result.key);
  });

  it('checks one again as it is', () => {
    const changed = CHEESE.replace('salt, enzymes.', 'salt, annatto, enzymes.');
    const again = recheckMember(RULE, EVIDENCE, rule(), product(changed), context);
    expect(again).toMatchObject({
      state: 'ready',
      check: { rules: [{ rule: { usesAll: true } }] },
    });
  });

  it('takes the maker’s own word, and at least two sources', () => {
    expect(brandRuleProblems(RULE, kb)).toEqual([]);
    expect(brandRuleProblems({ ...RULE, comesFrom: ['slaughter'] }, kb)).toEqual([
      expect.stringContaining('at least two'),
    ]);
    const certified = { kind: 'certification', date: '2026-12-01' } as const;
    expect(brandRuleProblems({ ...RULE, evidence: certified }, kb)).toEqual([
      'Only a statement from the maker can say it uses all of these.',
    ]);
  });
});

describe('a release with one', () => {
  it('reads back, and is another version than the same sources left open', () => {
    const release = buildRelease(kb, [rule()]);
    expect(readRelease(JSON.parse(JSON.stringify(release)))).toEqual({ release, problems: [] });
    expect(release.version).not.toBe(buildRelease(kb, [open({ id: 'mix' })]).version);
  });

  it('leaves a rule that doesn’t say it as it was', () => {
    expect(JSON.stringify(buildRelease(kb, [open()]).rules)).not.toContain('usesAll');
  });
});

describe('names.said', () => {
  it('joins sources left open with “or”, and ones the maker uses with “and”', () => {
    const { said } = namesFrom(kb);
    expect(said({ comesFrom: ['plant'] })).toBe('other plants');
    expect(said({ comesFrom: ['plant', 'egg'] })).toBe('other plants or eggs');
    expect(said({ comesFrom: ['plant', 'egg'], usesAll: true })).toBe(
      'other plants and eggs (the maker uses all of these and doesn’t say which)',
    );
  });
});
