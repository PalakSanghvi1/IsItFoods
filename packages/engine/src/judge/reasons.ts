import type { Diet, KnowledgeBase } from '../knowledge-base/types.ts';
import type { StructureProblem } from '../parser/parse-label.ts';
import type { EvidenceKind, RuleScope, SourceRule } from '../rules/rules.ts';
import type { Verdict } from '../verdict.ts';

// Reasons carry the ingredient database's own text, so the app can explain a verdict without
// generating prose (CLAUDE.md, rule 4).

/** An ingredient database entry, with the text the app can show about it. */
export interface IngredientRef {
  id: string;
  name: string;
  typicalSourceUs?: string;
  concern?: string;
  howToResolve?: string;
  notes?: string;
}

/** Why a diet choice excludes a category. */
export type ExcludedBy =
  { by: 'diet' } | { by: 'setting'; setting: string; label: string } | { by: 'override' };

/** A source category, with its label and why the diet choice excludes it, if it does. */
export interface CategoryRef {
  id: string;
  label: string;
  excludedBy?: ExcludedBy;
  /** True when only the shopper's own override allows it. */
  allowedByOverride?: true;
}

/** A verified brand or product rule. */
export interface RuleRef {
  id: string;
  scope: RuleScope;
  scopeId: string;
  /** The ingredient id it's limited to, like the cheese whose enzymes it settles. */
  within?: string;
  comesFrom: CategoryRef[];
  /** The maker uses every one of them, and doesn't say which is in this product. */
  usesAll?: true;
  evidence: { kind: EvidenceKind; date: string };
}

/**
 * Why one database entry got its verdict:
 * - `contains`: it always contains an excluded category (No).
 * - `may_come_from`: some of its possible sources are excluded (Can't confirm), or all are, or the
 *   maker uses them all and doesn't say which is in this product (No).
 * - `fits`: nothing it contains or may come from is excluded (Yes).
 * - `override`: the shopper's own override for it decided.
 */
export interface EntryReason {
  kind: 'contains' | 'may_come_from' | 'fits' | 'override';
  verdict: Verdict;
  ingredient: IngredientRef;
  /** What decided it: the excluded categories for No and Can't confirm, all of them for Yes. */
  categories: CategoryRef[];
  /** The possible sources that would fit, for Can't confirm and a No because the maker uses all. */
  fittingSources?: CategoryRef[];
  override?: 'allow' | 'avoid';
  /** Verified rules that settled where it comes from. */
  rules?: RuleRef[];
  /**
   * Rules for it here that were checked against a different version of this product's label, so
   * they don't count, and no broader rule took over from them unless it was checked against this
   * label.
   */
  staleRules?: RuleRef[];
  /** Qualifiers printed on the label ("animal") that changed what the rules alone say, or disagree. */
  labelQualifiers?: string[];
  /** The rules and the label's qualifiers name no source in common, so all of them count. */
  ruleDisagrees?: true;
  /** Possible sources the US allergen statement ruled out. */
  ruledOut?: CategoryRef[];
}

/**
 * Why an ingredient, or the product, got its verdict. An ingredient's reasons are the ones at its
 * own verdict, so a Can't confirm lists what can't be confirmed, not what fits.
 * - `ingredients`: the sub-ingredients (or, for the product, the ingredients) at this verdict.
 * - `options`: the options in "lard and/or soybean oil" that decided it.
 * - `unrecognized`: words that aren't in the ingredient database.
 * - `nothing_to_judge`: the label has no ingredients.
 * - `unclear_structure`: the list's brackets don't balance or match, so it may be cut short or
 *   misread. Only the product has it, and makes what would be Yes Incomplete.
 */
export type Reason =
  | EntryReason
  | { kind: 'ingredients'; verdict: Verdict; ingredients: string[] }
  | { kind: 'options'; verdict: Verdict; ingredients: string[] }
  | { kind: 'unrecognized'; verdict: 'incomplete'; words: string[] }
  | { kind: 'nothing_to_judge'; verdict: 'incomplete' }
  | { kind: 'unclear_structure'; verdict: 'incomplete'; problems: StructureProblem[] };

/** Looks up the database text that reasons carry. */
export interface References {
  ingredient(id: string): IngredientRef;
  category(id: string): CategoryRef;
  rule(rule: SourceRule): RuleRef;
}

export function references(
  kb: KnowledgeBase,
  diet: Diet,
  excluded: { category: string; by: 'diet' | 'setting' | 'override'; setting?: string }[],
  allowedByOverride: string[],
): References {
  const labels = new Map(kb.categories.map((c) => [c.id, c.label]));
  const settings = new Map(diet.settings.map((s) => [s.id, s.label]));
  const why = new Map(
    excluded.map((e): [string, ExcludedBy] => [
      e.category,
      e.by === 'setting'
        ? { by: 'setting', setting: e.setting!, label: settings.get(e.setting!)! }
        : { by: e.by },
    ]),
  );
  const entries = new Map(kb.ingredients.map((i) => [i.id, i]));

  const category = (id: string): CategoryRef => {
    const excludedBy = why.get(id);
    return {
      id,
      label: labels.get(id) ?? id,
      ...(excludedBy && { excludedBy }),
      ...(!excludedBy && allowedByOverride.includes(id) && { allowedByOverride: true as const }),
    };
  };
  return {
    ingredient(id) {
      const entry = entries.get(id)!;
      return {
        id,
        name: entry.name,
        ...(entry.typicalSourceUs && { typicalSourceUs: entry.typicalSourceUs }),
        ...(entry.concern && { concern: entry.concern }),
        ...(entry.howToResolve && { howToResolve: entry.howToResolve }),
        ...(entry.notes && { notes: entry.notes }),
      };
    },
    category,
    rule(rule) {
      return {
        id: rule.id,
        scope: rule.scope,
        scopeId: rule.scopeId,
        ...(rule.within && { within: rule.within }),
        comesFrom: rule.comesFrom.map(category),
        ...(rule.usesAll && { usesAll: rule.usesAll }),
        evidence: rule.evidence,
      };
    },
  };
}
