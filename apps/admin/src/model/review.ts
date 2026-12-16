/**
 * A suggestion as the engine sees it now: the product's current list, the active rules, the
 * published ingredient database, and the pre-check run again with them. Plain and tested.
 */
import {
  labelPlaces,
  matchLabel,
  namesFrom,
  openPlaces,
  parseLabel,
  readingFits,
  reviewSuggestion,
  sourceAnswers,
  type ApprovalContext,
  type ApprovalRule,
  type KnowledgeBase,
  type KnowledgeBaseRelease,
  type LabelPlace,
  type MatchedIngredient,
  type MatchedLabel,
  type Product,
  type Review,
  type SourceRule,
} from '@isitfoods/engine';
import type { Lookup, RuleRow, Suggestion } from '../api/types.ts';

/** A rule as the engine judges with it. */
export function sourceRule(row: RuleRow): SourceRule {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scope_id,
    market: row.market,
    ingredient: row.ingredient_id,
    ...(row.within_ingredient_id !== null && { within: row.within_ingredient_id }),
    comesFrom: row.comes_from,
    ...(row.uses_all && { usesAll: true }),
    verifiedLabels: row.labels.map((l) => ({ product: l.barcode, fingerprint: l.fingerprint })),
    evidence: { kind: row.evidence_kind, date: row.evidence_date },
  };
}

/** A product's current list, read by the engine. */
export interface ReadProduct {
  product: Product;
  list: { text: string; fingerprint: string; source: string; date: string };
  label: MatchedLabel;
  places: LabelPlace[];
  /** The active rules for the ingredients on the list, by id, as the function loads them. */
  rules: SourceRule[];
}

/** Null without a list. */
export function readProduct(
  lookup: Lookup | null,
  rows: readonly RuleRow[],
  kb: KnowledgeBase,
): ReadProduct | null {
  const list = lookup?.ingredients;
  if (!lookup || !list) return null;
  const label = matchLabel(parseLabel(list.text), kb);
  const on = new Set(ingredientsOn(label));
  return {
    product: {
      barcode: lookup.barcode,
      ...(lookup.product?.product_line_id && { productLine: lookup.product.product_line_id }),
      ...(lookup.product?.brand_id && { brand: lookup.product.brand_id }),
      ...(lookup.product?.manufacturer_id && { manufacturer: lookup.product.manufacturer_id }),
    },
    list: {
      text: list.text,
      fingerprint: list.fingerprint,
      source: list.source,
      date: list.source_date,
    },
    label,
    places: labelPlaces(label, kb),
    rules: rows
      .filter((r) => r.status === 'active' && on.has(r.ingredient_id))
      .map(sourceRule)
      .sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}

function ingredientsOn(label: MatchedLabel): string[] {
  const walk = (node: MatchedIngredient): string[] => [
    ...node.matches.map((m) => m.ingredientId),
    ...node.children.flatMap(walk),
  ];
  return label.ingredients.flatMap(walk);
}

/**
 * The pre-check as it stands today:
 * - `fresh`: the stored reading of the evidence, checked again with today's list, rules and
 *   ingredient database. `same` says whether that's still what was stored.
 * - `stored`: only what was stored, because the reading can't be checked again: the list or the
 *   ingredient database has changed under it.
 * - `none`: it hasn't been checked.
 */
export type CheckNow =
  | { kind: 'fresh'; review: Review; same: boolean }
  | { kind: 'stored'; review: Review }
  | { kind: 'none' };

export function checkNow(
  suggestion: Suggestion,
  product: ReadProduct | null,
  release: KnowledgeBaseRelease,
  today: string,
): CheckNow {
  const check = suggestion.ai_check;
  if (!check) return { kind: 'none' };
  if (!product) return { kind: 'stored', review: check.review };
  const open = openPlaces(product.places, suggestion.ingredient_id);
  if (!readingFits(check, open, product.list, release.version)) {
    return { kind: 'stored', review: check.review };
  }
  const { evidence, lookup } = suggestion;
  const review = reviewSuggestion(check.reading, {
    claim: {
      ingredient: suggestion.ingredient_id,
      comesFrom: suggestion.comes_from?.[0] ?? null,
      scope: suggestion.requested_scope ?? 'product',
      fingerprint: suggestion.label_fingerprint,
    },
    product: product.product,
    productName: lookup?.product?.name ?? null,
    brandName: lookup?.product?.brand ?? null,
    list: product.list,
    label: product.label,
    places: product.places,
    rules: product.rules,
    kb: release.knowledgeBase,
    hasPhoto: Boolean(evidence?.file_path),
    linkRead: check.checkedWith.linkRead,
    today,
  });
  return { kind: 'fresh', review, same: sameReview(review, check.review) };
}

/** Whether two reviews say the same to the reviewer. */
function sameReview(a: Review, b: Review): boolean {
  const said = (r: Review) =>
    JSON.stringify([
      r.title,
      r.action,
      r.checks.map((c) => [c.status, c.text]),
      r.rules.map((s) => [
        s.rule.ingredient,
        s.rule.within,
        s.rule.comesFrom,
        s.direction,
        s.effects.map((e) => [e.diet, e.preset, e.before, e.after]),
      ]),
    ]);
  return said(a) === said(b);
}

/** What the engine checks a rule against before it's approved. */
export function approvalContext(
  product: ReadProduct,
  kb: KnowledgeBase,
  today: string,
  { listChanged, existing }: Pick<ApprovalContext, 'listChanged' | 'existing'>,
): ApprovalContext {
  return {
    product: product.product,
    list: product.list,
    label: product.label,
    places: product.places,
    rules: product.rules,
    kb,
    today,
    listChanged,
    existing,
  };
}

/** Somewhere on the list a rule can be about: an ingredient, anywhere or inside another. */
export interface Spot {
  ingredient: string;
  within: string | null;
  name: string;
}

/** Every spot on the list, each once, in the list's order. */
export function spotsOn(places: readonly LabelPlace[], kb: KnowledgeBase): Spot[] {
  const names = namesFrom(kb);
  const spots = new Map<string, Spot>();
  for (const { ingredient, inside } of places) {
    for (const within of [...[...inside].reverse(), null]) {
      const key = `${ingredient}/${within ?? ''}`;
      if (spots.has(key)) continue;
      const where = within === null ? '' : ` (in ${names.inSentence(within)})`;
      spots.set(key, { ingredient, within, name: `${names.entry(ingredient)}${where}` });
    }
  }
  return [...spots.values()];
}

/**
 * Where an ingredient comes from as the editors have it: what's ticked, and that the maker uses them
 * all, which takes at least two.
 */
export function saidSources(
  comesFrom: string[],
  usesAll: boolean,
): Pick<ApprovalRule, 'comesFrom' | 'usesAll'> {
  return { comesFrom, ...(usesAll && comesFrom.length > 1 && { usesAll: true }) };
}

/** What a stored rule says about where its ingredient comes from, after "from". */
export function saidBy(row: Pick<RuleRow, 'comes_from' | 'uses_all'>, kb: KnowledgeBase): string {
  return namesFrom(kb).said({ comesFrom: row.comes_from, usesAll: row.uses_all });
}

/** The rules to start the editor with: the suggested ones, or the claim itself, or an empty one. */
export function startingRules(
  suggestion: Suggestion,
  review: Review | null,
  product: ReadProduct,
): ApprovalRule[] {
  if (review && review.rules.length > 0) {
    return review.rules.map(({ rule }) => ({
      ingredient: rule.ingredient,
      within: rule.within,
      comesFrom: rule.comesFrom,
    }));
  }
  const place =
    product.places.find((p) => p.ingredient === suggestion.ingredient_id) ?? product.places[0];
  if (!place) return [];
  // The claim's own source isn't filled in: the owner says what the evidence says.
  return [{ ingredient: place.ingredient, within: place.inside.at(-1) ?? null, comesFrom: [] }];
}

/** A claim as the shopper read it, with what it leaves out, or null for something else. */
export function claimAnswer(
  suggestion: Pick<Suggestion, 'ingredient_id' | 'comes_from'>,
  kb: KnowledgeBase,
): { text: string; detail: string | null } | null {
  const category = suggestion.comes_from?.[0];
  const entry = kb.ingredients.find((i) => i.id === suggestion.ingredient_id);
  if (category === undefined || !entry) return null;
  return sourceAnswers(entry, kb).find((a) => a.category === category) ?? null;
}

/** An ingredient's name as a title, without its note: "Cheese (rennet not stated)" is "Cheese". */
export function entryName(id: string | null, kb: KnowledgeBase): string | null {
  return id === null ? null : namesFrom(kb).entry(id);
}

export function categoryLabel(id: string, kb: KnowledgeBase): string {
  return kb.categories.find((c) => c.id === id)?.label ?? id;
}

/** "Jain (Strict)", or "Vegan" for a diet with one preset. */
export function presetName(diet: string, preset: string, kb: KnowledgeBase): string {
  const entry = kb.diets.find((d) => d.id === diet);
  if (!entry) return diet;
  if (entry.presets.length < 2) return entry.label;
  return `${entry.label} (${preset.charAt(0).toUpperCase()}${preset.slice(1)})`;
}
