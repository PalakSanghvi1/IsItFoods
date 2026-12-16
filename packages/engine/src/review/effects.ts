/**
 * What a rule would do to a product, found by judging the product with and without it. The judge
 * itself decides which rules win where, so a suggested rule's conflicts are exactly what it would
 * meet once it's active (build plan step 5.3).
 */
import { judgeLabel, type IngredientVerdict, type MatchVerdict } from '../judge/judge-label.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import type { MatchedLabel } from '../matcher/match-label.ts';
import { rulesForProduct, saysTheSame, type Product, type SourceRule } from '../rules/rules.ts';
import type { Verdict } from '../verdict.ts';

/** A diet preset's verdict for the product, without the rule and with it. */
export interface RuleEffect {
  diet: string;
  preset: string;
  before: Verdict;
  after: Verdict;
}

/**
 * How an active rule relates to the suggested one, where the suggested one reaches:
 * - `disagrees`: equally specific, and says something else. Both would count, so the ingredient can't
 *   be more certain than the two together. Publishing refuses two rules for one spot that disagree.
 * - `overridden`: a more specific rule with other sources, so the suggested one doesn't count there.
 * - `overrides`: a broader rule with other sources, which the suggested one takes over from.
 * - `stale`: a rule checked against another version of this product's list.
 * - `same`: equally specific, and says the same.
 * - `agrees`: a broader or narrower rule that says the same.
 */
export type RelationKind = 'disagrees' | 'overridden' | 'overrides' | 'stale' | 'same' | 'agrees';

export interface RelatedRule {
  kind: RelationKind;
  rule: SourceRule;
}

export interface RuleImpact {
  effects: RuleEffect[];
  related: RelatedRule[];
  /** The label's own words name none of the rule's sources, so both would count. */
  labelDisagrees: boolean;
}

/** The order relations are listed in: those that need a decision first. */
const KINDS: readonly RelationKind[] = [
  'disagrees',
  'overridden',
  'overrides',
  'stale',
  'same',
  'agrees',
];

/** What `rule` would do to this product, next to the active rules it has. */
export function ruleImpact(
  rule: SourceRule,
  rules: readonly SourceRule[],
  product: Product,
  label: MatchedLabel,
  fingerprint: string,
  kb: KnowledgeBase,
): RuleImpact {
  const others = rules.filter((r) => r.id !== rule.id);
  const without = rulesForProduct(others, product, fingerprint);
  const withRule = rulesForProduct([...others, rule], product, fingerprint);
  const effects: RuleEffect[] = [];
  const related = new Map<string, RelatedRule>();
  let labelDisagrees = false;

  const relate = (id: string, kind: RelationKind) => {
    const other = others.find((r) => r.id === id);
    const known = related.get(id);
    if (!other || (known && KINDS.indexOf(known.kind) <= KINDS.indexOf(kind))) return;
    related.set(id, { kind, rule: other });
  };
  const same = (id: string) => {
    const other = others.find((r) => r.id === id);
    return other !== undefined && saysTheSame(other, rule);
  };

  for (const diet of kb.diets) {
    for (const preset of diet.presets) {
      const before = judgeLabel(label, { diet: diet.id, preset }, without, kb);
      const after = judgeLabel(label, { diet: diet.id, preset }, withRule, kb);
      effects.push({ diet: diet.id, preset, before: before.verdict, after: after.verdict });

      // Which rules count where is the same for every diet, so once is enough.
      if (effects.length > 1) continue;
      const matchesBefore = matchesOf(before.ingredients, rule);
      matchesOf(after.ingredients, rule).forEach((match, i) => {
        const now = matchesBefore[i]?.rules ?? [];
        const then = match.rules ?? [];
        const counts = then.includes(rule.id);
        for (const id of then) {
          if (id === rule.id) continue;
          if (counts) relate(id, same(id) ? 'same' : 'disagrees');
          else relate(id, same(id) ? 'agrees' : 'overridden');
        }
        for (const id of now) {
          if (!then.includes(id)) relate(id, same(id) ? 'agrees' : 'overrides');
        }
        for (const id of [...(matchesBefore[i]?.staleRules ?? []), ...(match.staleRules ?? [])]) {
          relate(id, 'stale');
        }
        if (counts && match.ruleDisagrees) labelDisagrees = true;
      });
    }
  }
  // Publishing refuses two rules for one spot that disagree, whether or not either counts now.
  for (const other of others) {
    if (sameSpot(other, rule) && !saysTheSame(other, rule)) relate(other.id, 'disagrees');
  }
  return {
    effects,
    related: [...related.values()].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)),
    labelDisagrees,
  };
}

/** The judged matches the rule reaches, in the list's order. */
function matchesOf(
  ingredients: readonly IngredientVerdict[],
  rule: SourceRule,
  inside: readonly string[] = [],
): MatchVerdict[] {
  return ingredients.flatMap((node) => [
    ...node.matches.filter(
      (m) =>
        m.ingredientId === rule.ingredient &&
        (rule.within === undefined || inside.includes(rule.within)),
    ),
    ...matchesOf(node.children, rule, [...inside, ...node.matches.map((m) => m.ingredientId)]),
  ]);
}

/** Whether two rules are for exactly the same spot, so only one can be active. */
export function sameSpot(a: SourceRule, b: SourceRule): boolean {
  return (
    a.scope === b.scope &&
    a.scopeId === b.scopeId &&
    a.market === b.market &&
    a.ingredient === b.ingredient &&
    a.within === b.within
  );
}

/** Whether two lists name the same categories, in any order. */
export function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return [...new Set(a)].sort().join() === [...new Set(b)].sort().join();
}
