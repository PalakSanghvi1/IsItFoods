import { knowledgeBase as bundledKnowledgeBase } from '../knowledge-base/index.ts';
import type { KnowledgeBase } from '../knowledge-base/types.ts';

/** Rule scopes, from most to least specific. The most specific rule wins. */
export const RULE_SCOPES = ['product', 'product_line', 'brand', 'manufacturer'] as const;
export type RuleScope = (typeof RULE_SCOPES)[number];

/** Evidence kinds, from strongest to weakest (docs/diet-definitions.md). */
export const EVIDENCE_KINDS = [
  'manufacturer_statement',
  'certification',
  'label_qualifier',
  'community_report',
] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

/**
 * A verified fact: in this scope, this ingredient comes from these categories. It stores a fact,
 * never a verdict; each diet decides what the categories mean.
 */
export interface SourceRule {
  id: string;
  scope: RuleScope;
  /** The barcode, product line, brand or manufacturer it covers. */
  scopeId: string;
  /** "US" at launch. */
  market: string;
  /** The ingredient it settles, by ingredient id. */
  ingredient: string;
  /** Only where it appears inside this ingredient, like the enzymes in the cheese. */
  within?: string;
  /**
   * Where the ingredient comes from in this scope. It replaces the ingredient's "may come from"
   * list, but a qualifier printed on the label still counts (see `judgeLabel`).
   */
  comesFrom: string[];
  /**
   * The maker uses every one of the sources in `comesFrom`, and doesn't say which is in this product.
   * So it's No for a diet that excludes any of them: asking again won't settle it. Without it, the
   * sources are only those nobody has ruled out, and the ingredient can stay Can't confirm. Left out
   * rather than false, so a rule without it is the same as before there was one.
   */
  usesAll?: true;
  /** The labels it was checked against, by barcode. */
  verifiedLabels: { product: string; fingerprint: string }[];
  evidence: { kind: EvidenceKind; date: string };
}

/** Where a product sits in the brand hierarchy. */
export interface Product {
  /** The barcode. */
  barcode: string;
  productLine?: string;
  brand?: string;
  manufacturer?: string;
  /** Defaults to "US". */
  market?: string;
}

/** The rules that cover one product, ready for `judgeLabel`. */
export interface ProductRules {
  /** Rules that apply, most specific first. */
  rules: SourceRule[];
  /**
   * Rules that would apply, but were checked against a different version of this product's label,
   * most specific first. They still hold their place, so a broader rule doesn't take over where
   * they went stale (see `judgeLabel`).
   */
  stale: SourceRule[];
  /**
   * The ids of the rules in `rules` that were checked against this very label. Only these can
   * settle an ingredient where a more specific rule went stale. Missing means none.
   */
  checked?: string[];
}

/**
 * The rules that cover a product: those in its scopes and market, most specific first. A rule
 * that was checked against this product's label stops applying once the label text changes,
 * unless it was also checked against the new text.
 */
export function rulesForProduct(
  rules: readonly SourceRule[],
  product: Product,
  fingerprint: string,
): ProductRules {
  const covering = rules
    .filter((r) => coversProduct(r, product))
    .sort((a, b) => ruleRank(a) - ruleRank(b));
  const own = (r: SourceRule) => r.verifiedLabels.filter((l) => l.product === product.barcode);
  const isChecked = (r: SourceRule) => own(r).some((l) => l.fingerprint === fingerprint);
  const isStale = (r: SourceRule) => own(r).length > 0 && !isChecked(r);
  const applying = covering.filter((r) => !isStale(r));
  return {
    rules: applying,
    stale: covering.filter(isStale),
    checked: applying.filter(isChecked).map((r) => r.id),
  };
}

/** Whether a rule is in one of a product's scopes and its market, whatever list it was checked on. */
export function coversProduct(rule: SourceRule, product: Product): boolean {
  if (rule.market !== (product.market ?? 'US')) return false;
  switch (rule.scope) {
    case 'product':
      return rule.scopeId === product.barcode;
    case 'product_line':
      return rule.scopeId === product.productLine;
    case 'brand':
      return rule.scopeId === product.brand;
    case 'manufacturer':
      return rule.scopeId === product.manufacturer;
    default:
      return false;
  }
}

/** Lower is more specific: by scope, then a rule for one spot ("within") before a general one. */
export function ruleRank(rule: SourceRule): number {
  return RULE_SCOPES.indexOf(rule.scope) * 2 + (rule.within ? 0 : 1);
}

/** Every problem found in a set of rules, as readable messages. An empty list means they're valid. */
export function validateRules(
  rules: readonly SourceRule[],
  kb: KnowledgeBase = bundledKnowledgeBase,
): string[] {
  const problems: string[] = [];
  const ingredients = new Set(kb.ingredients.map((i) => i.id));
  const categories = new Set(kb.categories.map((c) => c.id));
  const ids = new Set<string>();
  const facts = new Map<string, SourceRule>();

  for (const rule of rules) {
    const where = `rule ${rule.id}`;
    if (ids.has(rule.id)) problems.push(`duplicate rule id "${rule.id}"`);
    ids.add(rule.id);
    if (!RULE_SCOPES.includes(rule.scope)) problems.push(`${where}: unknown scope "${rule.scope}"`);
    if (!ingredients.has(rule.ingredient))
      problems.push(`${where}: unknown ingredient "${rule.ingredient}"`);
    if (rule.within && !ingredients.has(rule.within))
      problems.push(`${where}: unknown ingredient "${rule.within}"`);
    if (rule.comesFrom.length === 0)
      problems.push(`${where}: says nothing about where it comes from`);
    for (const c of rule.comesFrom) {
      if (!categories.has(c)) problems.push(`${where}: unknown category "${c}"`);
    }
    if (rule.usesAll !== undefined) {
      if (rule.usesAll !== true) problems.push(`${where}: usesAll is true or left out`);
      if (new Set(rule.comesFrom).size < 2)
        problems.push(`${where}: says the maker uses all of its sources, but names only one`);
      if (rule.evidence.kind !== 'manufacturer_statement')
        problems.push(`${where}: only the maker can say it uses all of these sources`);
    }
    if (!EVIDENCE_KINDS.includes(rule.evidence.kind)) {
      problems.push(`${where}: unknown evidence "${rule.evidence.kind}"`);
    }
    if (!isDate(rule.evidence.date)) {
      problems.push(`${where}: evidence date "${String(rule.evidence.date)}" isn't a date`);
    }
    if (rule.verifiedLabels.length === 0)
      problems.push(`${where}: wasn't checked against any label`);
    if (rule.verifiedLabels.some((l) => !isFilled(l?.product) || !isFilled(l?.fingerprint))) {
      problems.push(`${where}: a label it was checked against has no barcode or fingerprint`);
    }
    if (rule.scope === 'product' && !rule.verifiedLabels.some((l) => l.product === rule.scopeId)) {
      problems.push(`${where}: wasn't checked against its own product's label`);
    }

    // Two rules for the same spot that disagree need an admin to settle them.
    const key = [rule.scope, rule.scopeId, rule.market, rule.ingredient, rule.within ?? ''].join(
      '|',
    );
    const other = facts.get(key);
    if (other && !saysTheSame(other, rule)) {
      problems.push(`rules ${other.id} and ${rule.id} disagree about ${rule.ingredient}`);
    }
    facts.set(key, rule);
  }
  return problems;
}

/**
 * What's wrong with saying the maker uses all of these sources (`usesAll`), in words the admin page
 * can show. `kind` is null while the evidence isn't filled in yet, which is said apart.
 */
export function usesAllProblems(comesFrom: readonly string[], kind: EvidenceKind | null): string[] {
  const problems: string[] = [];
  if (new Set(comesFrom).size < 2) {
    problems.push(
      'Tick every source the maker uses, at least two, or say it could be any of them.',
    );
  }
  if (kind !== null && kind !== 'manufacturer_statement') {
    problems.push('Only a statement from the maker can say it uses all of these.');
  }
  return problems;
}

/** Whether two rules say the same about where an ingredient comes from, in any order. */
export function saysTheSame(
  a: Pick<SourceRule, 'comesFrom' | 'usesAll'>,
  b: Pick<SourceRule, 'comesFrom' | 'usesAll'>,
): boolean {
  const sources = (r: typeof a) => [...new Set(r.comesFrom)].sort().join();
  return sources(a) === sources(b) && (a.usesAll ?? false) === (b.usesAll ?? false);
}

/** A real date as YYYY-MM-DD, as the database gives it. */
export function isDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function isFilled(value: unknown): boolean {
  return typeof value === 'string' && value !== '';
}
