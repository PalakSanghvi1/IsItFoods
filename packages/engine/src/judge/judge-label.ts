import { knowledgeBase as bundledKnowledgeBase } from '../knowledge-base/index.ts';
import type { Diet, Ingredient, KnowledgeBase } from '../knowledge-base/types.ts';
import {
  matchLabel,
  namesProductPart,
  type IngredientMatch,
  type MatchedIngredient,
  type MatchedLabel,
} from '../matcher/match-label.ts';
import { phraseKey } from '../matcher/normalize.ts';
import { parseLabel } from '../parser/parse-label.ts';
import { ruleRank, type ProductRules, type SourceRule } from '../rules/rules.ts';
import { worstVerdict, type Verdict } from '../verdict.ts';
import { references, type EntryReason, type Reason, type References } from './reasons.ts';
import { sourceVerdict } from './sources.ts';

export type Override = 'allow' | 'avoid';

/** A diet as one shopper has set it up. */
export interface DietChoice {
  /** A diet id from the ingredient database, e.g. "vegetarian" or "jain". */
  diet: string;
  /** Defaults to the diet's first preset. */
  preset?: string;
  /** Settings the shopper changed from the preset's defaults, by setting id. */
  settings?: Record<string, boolean>;
  /** The shopper's own overrides for whole categories, beyond the listed settings. */
  categories?: Record<string, Override>;
  /** The shopper's own overrides for single ingredients, by ingredient id. */
  ingredients?: Record<string, Override>;
}

/** A category the diet choice excludes, and why. */
export interface ExcludedCategory {
  category: string;
  /** `diet`: the diet always excludes it. `setting`: a setting that's on. `override`: the shopper's own. */
  by: 'diet' | 'setting' | 'override';
  setting?: string;
}

export interface MatchVerdict {
  ingredientId: string;
  verdict: Verdict;
  /** What the entry always contains. */
  alwaysContains: string[];
  /** Where it may come from, after qualifiers, rules and the allergen statement. */
  mayComeFrom: string[];
  /** Categories it always contains that the diet excludes. Any of these makes it No. */
  excludedAlways: string[];
  /**
   * Possible sources the diet excludes: Can't confirm, or No when that's every possible source, or
   * when the maker uses them all (`usesAll`).
   */
  excludedMaybe: string[];
  /** Possible sources ruled out because the US allergen statement doesn't list milk or egg. */
  ruledOut: string[];
  /** The shopper's own override for this ingredient, which decides it. */
  override?: Override;
  /** Verified brand or product rules that settled where it comes from, by rule id. */
  rules?: string[];
  /**
   * Qualifiers printed on the label ("animal", "soy / sunflower") that changed what the rules alone
   * say or disagree with them, as printed. The label in hand counts too.
   */
  labelQualifiers?: string[];
  /** The rules and the label's qualifiers name no source in common, so all of them count. */
  ruleDisagrees?: true;
  /** The rules say the maker uses every one of these sources, and not which is in this product. */
  usesAll?: true;
  /**
   * Rules for this spot checked against a different version of this product's label, by rule id.
   * They don't count, and no broader rule takes over from them unless it was checked against
   * this label.
   */
  staleRules?: string[];
}

/**
 * How an ingredient's verdict was reached:
 * - `ingredient`: from its database entries.
 * - `sub_ingredients`: its listed sub-ingredients, plus whatever its entries always contain or a
 *   verified rule says, and any entry in its name that the sub-ingredients don't settle (the
 *   peppers in "pepper sauce").
 * - `both`: the worst of its entries and its sub-ingredients.
 * - `options`: one of the options in "lard and/or soybean oil".
 * - `unrecognized`: something in it isn't in the database.
 */
export type VerdictBasis = 'ingredient' | 'sub_ingredients' | 'both' | 'options' | 'unrecognized';

export interface IngredientVerdict {
  text: string;
  verdict: Verdict;
  basis: VerdictBasis;
  matches: MatchVerdict[];
  unrecognized: string[];
  /** Why it got its verdict, in the ingredient database's own words. Never empty. */
  reasons: Reason[];
  /** Sub-ingredients. Parentheticals that only describe the ingredient ("soy") aren't included. */
  children: IngredientVerdict[];
  childrenAreAlternatives: boolean;
}

export interface DietVerdict {
  diet: string;
  preset: string;
  /** The worst ingredient's verdict, but never Yes for a list whose brackets don't match up. */
  verdict: Verdict;
  /** The ingredients that decided it, or the list's structure problems. Never empty. */
  reasons: Reason[];
  excluded: ExcludedCategory[];
  /** Categories the shopper allowed with an override. */
  allowedByOverride: string[];
  ingredients: IngredientVerdict[];
  /** Possible sources the US allergen statement rules out in every ingredient. */
  ruledOutByAllergenStatement: string[];
  /** Rules that no longer apply because the label changed since they were checked, by rule id. */
  staleRules: string[];
}

/**
 * Decides whether a matched label fits one diet, ingredient by ingredient. The worst ingredient
 * decides the product: No, then Incomplete, then Can't confirm, then Yes. It never says Yes while
 * anything is unrecognized, or while the list's brackets don't match up. Assumes a US label.
 *
 * "May contain" and shared-equipment warnings don't count: they're about cross-contact for people
 * with allergies, not what's in the recipe.
 *
 * Verified rules for the product (from `rulesForProduct`) replace an ingredient's "may come from"
 * list with its confirmed source. A composite food's list doesn't overrule them, but a qualifier
 * printed on the label still counts (see `sourcesWithRules`). A rule checked against a different
 * version of the label doesn't count, and still holds its place (see `settlingRules`).
 */
export function judgeLabel(
  label: MatchedLabel,
  choice: DietChoice,
  rules: ProductRules = { rules: [], stale: [] },
  kb: KnowledgeBase = bundledKnowledgeBase,
): DietVerdict {
  const diet = kb.diets.find((d) => d.id === choice.diet);
  if (!diet) throw new Error(`Unknown diet "${choice.diet}"`);
  const preset = choice.preset ?? diet.presets[0]!;
  if (!diet.presets.includes(preset)) throw new Error(`Unknown preset "${preset}" for ${diet.id}`);

  const entries = new Map(kb.ingredients.map((i) => [i.id, i]));
  const excluded = excludedCategories(diet, preset, choice, kb);
  for (const id of Object.keys(choice.ingredients ?? {})) {
    if (!entries.has(id)) throw new Error(`Unknown ingredient "${id}"`);
  }
  const allowedByOverride = Object.entries(choice.categories ?? {})
    .filter(([, o]) => o === 'allow')
    .map(([c]) => c);
  const context: Context = {
    excluded: new Set(excluded.map((e) => e.category)),
    overrides: choice.ingredients ?? {},
    ruledOut: allergenRuledOut(label, kb),
    entries,
    rules: rules.rules,
    stale: rules.stale,
    checked: new Set(rules.checked ?? []),
    refs: references(kb, diet, excluded, allowedByOverride),
  };

  const ingredients = label.ingredients
    .filter(isIngredient)
    .map((i) => judgeIngredient(i, context));
  const fromIngredients = worstVerdict(ingredients.map((i) => i.verdict));
  // A list whose brackets don't match up may be cut short, or have sub-ingredients in the wrong
  // place, so it's never Yes. A No or Can't confirm stands: what's there already rules out Yes.
  const problems = label.structureProblems;
  const verdict = fromIngredients === 'yes' && problems.length > 0 ? 'incomplete' : fromIngredients;
  const reasons: Reason[] = [];
  if (ingredients.length === 0) reasons.push({ kind: 'nothing_to_judge', verdict: 'incomplete' });
  else if (verdict === fromIngredients) {
    reasons.push({ kind: 'ingredients', verdict, ingredients: atVerdict(ingredients, verdict) });
  }
  if (verdict === 'incomplete' && problems.length > 0) {
    reasons.push({ kind: 'unclear_structure', verdict: 'incomplete', problems });
  }

  return {
    diet: diet.id,
    preset,
    verdict,
    reasons,
    excluded,
    allowedByOverride,
    ingredients,
    ruledOutByAllergenStatement: context.ruledOut,
    staleRules: rules.stale.map((r) => r.id),
  };
}

interface Context {
  excluded: Set<string>;
  overrides: Record<string, Override>;
  ruledOut: string[];
  entries: Map<string, Ingredient>;
  /** Most specific first. */
  rules: SourceRule[];
  /** Rules checked against a different version of this product's label. */
  stale: SourceRule[];
  /** The ids of the rules checked against this very label. */
  checked: Set<string>;
  refs: References;
}

function excludedCategories(
  diet: Diet,
  preset: string,
  choice: DietChoice,
  kb: KnowledgeBase,
): ExcludedCategory[] {
  const out = new Map<string, ExcludedCategory>();
  for (const category of diet.excluded) out.set(category, { category, by: 'diet' });
  for (const id of Object.keys(choice.settings ?? {})) {
    if (!diet.settings.some((s) => s.id === id))
      throw new Error(`Unknown setting "${id}" for ${diet.id}`);
  }
  for (const setting of diet.settings) {
    if (!(choice.settings?.[setting.id] ?? setting.defaults[preset])) continue;
    for (const category of setting.categories) {
      out.set(category, { category, by: 'setting', setting: setting.id });
    }
  }
  for (const [category, override] of Object.entries(choice.categories ?? {})) {
    if (!kb.categories.some((c) => c.id === category))
      throw new Error(`Unknown category "${category}"`);
    if (override === 'allow') out.delete(category);
    else out.set(category, { category, by: 'override' });
  }
  return [...out.values()];
}

// --- One ingredient ---

/**
 * Parentheticals that only describe their parent aren't ingredients. A section header that names
 * no ingredient is judged by the items under it.
 */
function isIngredient(item: MatchedIngredient): boolean {
  if (item.status === 'section') return item.children.length > 0;
  return item.status !== 'qualifier';
}

/** `within`: the ingredient ids of everything this ingredient sits inside. */
function judgeIngredient(
  node: MatchedIngredient,
  context: Context,
  within: string[] = [],
): IngredientVerdict {
  const inside = [...within, ...node.matches.map((m) => m.ingredientId)];
  const children = node.children
    .filter(isIngredient)
    .map((c) => judgeIngredient(c, context, inside));
  const matches = node.matches.map((m) => judgeMatch(m, context, within));
  const unrecognized = node.status === 'unknown' || node.status === 'partial';
  const fromChildren = node.childrenAreAlternatives
    ? oneOf(children.map((c) => c.verdict))
    : worstVerdict(children.map((c) => c.verdict));

  // Listed sub-ingredients settle what a composite food may contain ("cheese (milk, cultures,
  // salt, microbial enzymes)"). Every other entry in the name is judged as usual: in "cayenne
  // pepper sauce (...)" they settle the sauce, but the peppers count as peppers.
  const settledBy = (m: MatchVerdict) => context.entries.get(m.ingredientId)?.composite === true;
  // A verified rule for the product says where the food itself comes from, so its verdict still
  // counts alongside the list's: a rule that says this seasoning has meat in it wins.
  const listDecides = (m: MatchVerdict) => settledBy(m) && m.rules === undefined;

  const result = (verdict: Verdict, basis: VerdictBasis): IngredientVerdict => {
    // Every reason that could explain it, then the ones at its verdict.
    const candidates: Reason[] = [];
    if (basis !== 'options') {
      for (const m of matches) {
        const reason = entryReason(m, context, basis === 'sub_ingredients' && listDecides(m));
        if (reason) candidates.push(reason);
      }
    }
    if (children.length > 0) {
      candidates.push({
        kind: basis === 'options' ? 'options' : 'ingredients',
        verdict: fromChildren,
        ingredients: node.childrenAreAlternatives
          ? children.map((c) => c.text)
          : atVerdict(children, fromChildren),
      });
    }
    if (unrecognized) {
      const words = node.unrecognized.length > 0 ? node.unrecognized : [node.text];
      candidates.push({ kind: 'unrecognized', verdict: 'incomplete', words });
    }
    const reasons = candidates.filter((r) => r.verdict === verdict);
    return {
      text: node.text,
      verdict,
      basis,
      matches,
      unrecognized: node.unrecognized,
      reasons: reasons.length > 0 ? reasons : candidates,
      children,
      childrenAreAlternatives: node.childrenAreAlternatives,
    };
  };
  const own = matches.map((m) => m.verdict);

  if (children.length === 0) {
    return unrecognized
      ? result(worstVerdict([...own, 'incomplete']), 'unrecognized')
      : result(worstVerdict(own), 'ingredient');
  }

  if (node.optionsInName) return result(fromChildren, 'options');

  // A full list settles a name with nothing recognized ("leavening (baking soda)"), a name with a
  // composite food in it, along with the words in it the database doesn't know ("ancho kimchi
  // seasoning (...)"), and a partly recognized name it's plainly the recipe of. The other entries
  // in the name keep their own verdicts, and what a settled entry always contains still counts, as
  // does a verified rule about it.
  const settles =
    fromChildren !== 'incomplete' &&
    listsEverything(node) &&
    (matches.length === 0 ||
      matches.some(settledBy) ||
      (unrecognized && isRecipeOfName(node, matches)));
  if (settles) {
    const fromEntries = matches.map((m) => (listDecides(m) ? alwaysVerdict(m) : m.verdict));
    return result(worstVerdict([...fromEntries, fromChildren]), 'sub_ingredients');
  }
  return unrecognized
    ? result(worstVerdict([...own, fromChildren, 'incomplete']), 'unrecognized')
    : result(worstVerdict([...own, fromChildren]), 'both');
}

function judgeMatch(m: IngredientMatch, context: Context, within: string[]): MatchVerdict {
  const override = context.overrides[m.ingredientId];
  const { rules, stale } = settlingRules(m.ingredientId, within, context);
  const { sources, labelQualifiers, disagrees, usesAll } = sourcesWithRules(m, rules);
  // The allergen statement can rule out possible sources, but never every one of them. Nor does it
  // settle a label and a rule that disagree: "animal lecithin" with a rule that says plant, or "soy
  // lecithin" with a rule that says egg, is a contradiction for someone to check, not a Yes.
  const removable = disagrees ? [] : sources.filter((c) => context.ruledOut.includes(c));
  const ruledOut = removable.length < sources.length ? removable : [];
  const may = sources.filter((c) => !ruledOut.includes(c));
  const excludedAlways = m.alwaysContains.filter((c) => context.excluded.has(c));
  const excludedMaybe = may.filter((c) => context.excluded.has(c));

  const verdict: Verdict = override
    ? override === 'allow'
      ? 'yes'
      : 'no'
    : sourceVerdict(m.alwaysContains, may, context.excluded, usesAll);

  return {
    ingredientId: m.ingredientId,
    verdict,
    alwaysContains: m.alwaysContains,
    mayComeFrom: may,
    excludedAlways,
    excludedMaybe,
    ruledOut,
    ...(override && { override }),
    ...(rules.length > 0 && { rules: rules.map((r) => r.id) }),
    ...(labelQualifiers && { labelQualifiers }),
    ...(disagrees && { ruleDisagrees: true as const }),
    ...(usesAll && { usesAll }),
    ...(stale.length > 0 && { staleRules: stale.map((r) => r.id) }),
  };
}

/**
 * The most specific rules for an ingredient at this spot. Rules tied for most specific all count,
 * so if they disagree the ingredient stays Can't confirm.
 *
 * A rule checked against a different version of this product's label doesn't count, but it still
 * holds its place: a rule no more specific than it settles the ingredient only if it was checked
 * against this very label. It didn't settle it before the label changed either, and the change may
 * be the very one the stale rule was about. `stale` is the stale rules that would have come first.
 */
function settlingRules(
  ingredient: string,
  within: string[],
  context: Context,
): { rules: SourceRule[]; stale: SourceRule[] } {
  const fits = (r: SourceRule) =>
    r.ingredient === ingredient && (!r.within || within.includes(r.within));
  const stale = context.stale.filter(fits);
  const held = Math.min(...stale.map(ruleRank));
  const fitting = context.rules.filter(
    (r) => fits(r) && (ruleRank(r) < held || context.checked.has(r.id)),
  );
  const best = Math.min(...fitting.map(ruleRank));
  return {
    rules: fitting.filter((r) => ruleRank(r) === best),
    stale: stale.filter((r) => ruleRank(r) <= best),
  };
}

/**
 * Where an entry may come from once verified rules count. The rules replace the database's list,
 * but a qualifier printed on the label still counts, since the label in hand is the source of
 * truth: "soy" in "soy lecithin", "animal" in "enzymes (animal)". When one narrowed the list, each
 * rule keeps only the sources the label allows. When a rule names none of them, the label and the
 * rule disagree, and all their sources count, so it's Yes only if the diet allows all of them.
 *
 * `usesAll` is that the maker uses every one of the sources left. It takes every one of the rules to
 * say so, since tied rules that don't agree leave the ingredient open, and so does a label that
 * disagrees. A label that narrows a mix to one source settles it: "enzymes (microbial)" is microbial.
 */
function sourcesWithRules(
  m: IngredientMatch,
  rules: SourceRule[],
): { sources: string[]; labelQualifiers?: string[]; disagrees?: true; usesAll?: true } {
  if (rules.length === 0) return { sources: m.mayComeFrom };
  const fromRules = [...new Set(rules.flatMap((r) => r.comesFrom))];
  const mix = rules.every((r) => r.usesAll === true) && { usesAll: true as const };
  const narrowing = m.qualifiers.filter((q) => q.narrowed);
  if (narrowing.length === 0) return { sources: fromRules, ...mix };

  const label = m.mayComeFrom;
  const kept = rules.map((r) => r.comesFrom.filter((c) => label.includes(c)));
  const disagrees = kept.some((k) => k.length === 0);
  const sources = disagrees ? [...new Set([...fromRules, ...label])] : [...new Set(kept.flat())];
  const changed =
    disagrees || sources.length !== fromRules.length || sources.some((c) => !fromRules.includes(c));
  return {
    sources,
    ...(changed && { labelQualifiers: narrowing.map((q) => q.text) }),
    ...(disagrees ? { disagrees: true as const } : mix),
  };
}

/** The texts of the ingredients at this verdict. */
function atVerdict(items: IngredientVerdict[], verdict: Verdict): string[] {
  return items.filter((i) => i.verdict === verdict).map((i) => i.text);
}

/**
 * Why one entry got its verdict. With `alwaysOnly`, only what it always contains counts, because
 * its sub-ingredients settled the rest.
 */
function entryReason(
  m: MatchVerdict,
  context: Context,
  alwaysOnly: boolean,
): EntryReason | undefined {
  const { refs } = context;
  const ingredient = refs.ingredient(m.ingredientId);
  const rules = m.rules?.map((id) => refs.rule(context.rules.find((r) => r.id === id)!));
  const stale = m.staleRules?.map((id) => refs.rule(context.stale.find((r) => r.id === id)!));
  const evidence = {
    ...(rules && { rules }),
    ...(stale && { staleRules: stale }),
    ...(m.labelQualifiers && { labelQualifiers: m.labelQualifiers }),
    ...(m.ruleDisagrees && { ruleDisagrees: m.ruleDisagrees }),
    ...(m.ruledOut.length > 0 && { ruledOut: m.ruledOut.map(refs.category) }),
  };
  const all = [...m.alwaysContains, ...m.mayComeFrom].map(refs.category);
  if (m.override) {
    return {
      kind: 'override',
      verdict: m.verdict,
      ingredient,
      categories: all,
      override: m.override,
      ...evidence,
    };
  }
  if (m.excludedAlways.length > 0) {
    const categories = m.excludedAlways.map(refs.category);
    return { kind: 'contains', verdict: 'no', ingredient, categories, ...evidence };
  }
  if (alwaysOnly) return undefined;
  if (m.excludedMaybe.length > 0) {
    const fitting = m.mayComeFrom.filter((c) => !m.excludedMaybe.includes(c));
    return {
      kind: 'may_come_from',
      verdict: m.verdict,
      ingredient,
      categories: m.excludedMaybe.map(refs.category),
      ...(fitting.length > 0 && { fittingSources: fitting.map(refs.category) }),
      ...evidence,
    };
  }
  return { kind: 'fits', verdict: 'yes', ingredient, categories: all, ...evidence };
}

/** The verdict from what an entry always contains, ignoring where it may come from. */
function alwaysVerdict(m: MatchVerdict): Verdict {
  if (m.override) return m.verdict;
  return m.excludedAlways.length > 0 ? 'no' : 'yes';
}

/** One of several options: No only if every option is, and never Yes if any option isn't. */
function oneOf(verdicts: Verdict[]): Verdict {
  if (verdicts.every((v) => v === 'no')) return 'no';
  if (verdicts.includes('incomplete')) return 'incomplete';
  return verdicts.every((v) => v === 'yes') ? 'yes' : 'cant_confirm';
}

/** "including", "such as" and "contains" introduce a partial list: "spices (including paprika)". */
const PARTIAL_LIST = /^(?:including|includes|such\s+as|incl\b|contains?)\b/i;

/** The US major food allergens, which labels often add in parentheses: "whey (milk)". */
const ALLERGENS = new Set(
  [
    'milk',
    'egg',
    'wheat',
    'soy',
    'soya',
    'soybean',
    'fish',
    'shellfish',
    'crustacean',
    'crustacean shellfish',
    'peanut',
    'tree nut',
    'sesame',
    'almond',
    'brazil nut',
    'cashew',
    'coconut',
    'hazelnut',
    'macadamia',
    'pecan',
    'pine nut',
    'pistachio',
    'walnut',
    'shrimp',
    'crab',
    'lobster',
    'crawfish',
  ].map(phraseKey),
);

/**
 * Whether a partly recognized name's sub-ingredients are plainly the recipe of the food it names,
 * so they settle the words the database doesn't know. A section header that names a part of the
 * product holds its recipe ("Vanilla Sandwich Cookie: ..."). A name whose recognized entries are
 * all in the list names what the food is made of, and the other words name its form: "rice crisp
 * (rice flour, sugar, salt)". A name with a composite food in it is settled by that food's list
 * (see `judgeIngredient`). In "whey mystery (salt)", nothing ties the list to "mystery", so it
 * stays unrecognized, and the same goes for a header: "salt mystery: water".
 *
 * Only what the list definitely contains counts. In "salt mystery (salt or water)" the salt is
 * just one of the options, so it doesn't tie the list to the name.
 */
function isRecipeOfName(node: MatchedIngredient, matches: MatchVerdict[]): boolean {
  // Options never tie a list to a name, not even a header's: "Salt Mystery Component: Salt or Water".
  if (node.childrenAreAlternatives) return false;
  if (node.section && namesProductPart(node.text)) return true;
  const listed = new Set<string>();
  const walk = (items: MatchedIngredient[]) => {
    for (const item of items.filter(isIngredient)) {
      // "salt or sugar" names both options, but has neither for certain.
      if (!item.optionsInName) for (const m of item.matches) listed.add(m.ingredientId);
      if (!item.childrenAreAlternatives) walk(item.children);
    }
  };
  walk(node.children);
  return matches.every((m) => listed.has(m.ingredientId));
}

/**
 * Whether the parentheticals list everything in the ingredient, rather than a partial list or
 * the allergens it contains ("seasoning (milk)").
 */
function listsEverything(node: MatchedIngredient): boolean {
  const children = node.children.filter(isIngredient);
  if (children.some((c) => PARTIAL_LIST.test(c.text))) return false;
  return !children.every((c) => ALLERGENS.has(phraseKey(c.text)));
}

// --- Label-wide evidence ---

/**
 * US law requires milk and egg to be declared, even inside flavors and enzymes. So when the label
 * has an allergen statement we can fully read, a missing milk or egg rules those sources out. It
 * can't rule out meat, which isn't an allergen. A statement whose brackets don't match up may be
 * cut short ("Contains: Soy (") or misread, so it doesn't count.
 */
function allergenRuledOut(label: MatchedLabel, kb: KnowledgeBase): string[] {
  if (label.contains.length === 0) return [];
  const declared = new Set<string>();
  let readable = true;
  const walk = (i: MatchedIngredient) => {
    if (i.status === 'unknown' || i.status === 'partial') readable = false;
    for (const m of i.matches)
      for (const c of [...m.alwaysContains, ...m.mayComeFrom]) declared.add(c);
    i.children.forEach(walk);
  };
  const statement = matchLabel(parseLabel(label.contains.join(', ')), kb);
  statement.ingredients.forEach(walk);
  if (!readable || statement.structureProblems.length > 0) return [];

  const ruledOut: string[] = [];
  if (!declared.has('dairy')) ruledOut.push('dairy', 'butter', 'rennet_byproduct');
  if (!declared.has('egg')) ruledOut.push('egg');
  return ruledOut;
}
