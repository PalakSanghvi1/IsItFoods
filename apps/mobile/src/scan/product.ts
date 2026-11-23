/**
 * What the app shows about a looked-up product: its name, where its ingredients came from, and
 * each diet's verdict. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import {
  judgeLabel,
  labelFingerprint,
  matchLabel,
  parseLabel,
  rulesForProduct,
  type Diet,
  type DietVerdict,
  type KnowledgeBase,
  type MatchedLabel,
  type Product,
  type ProductRules,
  type SourceRule,
  type Verdict,
} from '@isitfoods/engine';

import { dietChoices, dietName, type Preferences } from '../diets/preferences';
import type {
  CheckLabelReason,
  IngredientSource,
  LookupIngredients,
  LookupProduct,
} from './lookup';

export interface DietResult {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  verdict: Verdict;
}

/** One checked diet's full verdict, with the reasons behind it. */
export interface DietJudgement {
  dietId: string;
  /** The diet as the app names it, e.g. "Jain · Standard". */
  name: string;
  diet: Diet;
  verdict: DietVerdict;
}

/** What a result shows for one ingredient list, from a single parse. */
export interface LabelCheck {
  judgements: DietJudgement[];
  /** The label's "May contain" and shared-equipment warnings, as the parser split them. They never count. */
  mayContain: string[];
  /**
   * Verified rules for the product that were checked against a different version of this list,
   * so they don't count here (CLAUDE.md, rule 6).
   */
  stale: SourceRule[];
}

/**
 * The verified rules (build plan step 4.8b) that could cover a product, from the downloaded
 * ingredient database, and the product they're picked for.
 */
export interface ProductFacts {
  rules: readonly SourceRule[];
  product: Product;
}

/**
 * Where a product sits for verified rules: its 14-digit barcode, and the brand, product line and
 * maker ids its lookup returned (Open Food Facts products have none). US only at launch.
 */
export function ruleProduct(barcode: string, product?: LookupProduct | null): Product {
  return {
    barcode,
    ...(product?.brandId && { brand: product.brandId }),
    ...(product?.productLineId && { productLine: product.productLineId }),
    ...(product?.manufacturerId && { manufacturer: product.manufacturerId }),
    market: 'US',
  };
}

/**
 * The rules that apply to this list of this product. The fingerprint is always worked out here,
 * from the very text being judged, never taken from a lookup, so a rule checked against a
 * product's label counts only for that label's text (CLAUDE.md, rule 6).
 */
export function productRules(text: string, facts?: ProductFacts): ProductRules | undefined {
  return facts && rulesForProduct(facts.rules, facts.product, labelFingerprint(text));
}

/**
 * Each checked diet's verdict for an ingredient list, with the shopper's settings and overrides,
 * and the label's "May contain" warnings. With `facts`, the product's verified rules settle what
 * they can.
 */
export function checkLabel(
  text: string,
  prefs: Preferences,
  kb: KnowledgeBase,
  facts?: ProductFacts,
): LabelCheck {
  const label = matchLabel(parseLabel(text), kb);
  const rules = productRules(text, facts);
  return {
    judgements: judgeMatched(label, prefs, kb, rules),
    mayContain: label.mayContain,
    stale: rules?.stale ?? [],
  };
}

/** Each checked diet's verdict for an ingredient list (see `checkLabel`). */
export function judgeProduct(
  text: string,
  prefs: Preferences,
  kb: KnowledgeBase,
  facts?: ProductFacts,
): DietJudgement[] {
  return judgeMatched(matchLabel(parseLabel(text), kb), prefs, kb, productRules(text, facts));
}

/**
 * Each checked diet's verdict for a label the matcher has already read, with the rules
 * `productRules` picked for that label's text, if any.
 */
export function judgeMatched(
  label: MatchedLabel,
  prefs: Preferences,
  kb: KnowledgeBase,
  rules?: ProductRules,
): DietJudgement[] {
  return dietChoices(prefs, kb).map((choice) => {
    const diet = kb.diets.find((d) => d.id === choice.diet)!;
    return {
      dietId: diet.id,
      name: dietName(diet, prefs.diets[diet.id]!),
      diet,
      verdict: judgeLabel(label, choice, rules, kb),
    };
  });
}

/** Just each checked diet's verdict, for chips. */
export function labelVerdicts(
  text: string,
  prefs: Preferences,
  kb: KnowledgeBase,
  facts?: ProductFacts,
): DietResult[] {
  return judgeProduct(text, prefs, kb, facts).map((j) => ({
    dietId: j.dietId,
    name: j.name,
    verdict: j.verdict.verdict,
  }));
}

/**
 * A product name as it should read. USDA lists most names in capitals ("SNACKING ROUND MUESLI
 * BUNS"), so a name with no lowercase letters is put in title case. Other names are left alone.
 */
export function displayName(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, ' ');
  if (/[a-z]/.test(trimmed) || !/[A-Z]/.test(trimmed)) return trimmed;
  return trimmed
    .toLowerCase()
    .split(' ')
    .map((word) =>
      word.replace(/^([^a-z]*)([a-z])/, (_, lead: string, c: string) => lead + c.toUpperCase()),
    )
    .join(' ');
}

/**
 * A product's name as it should read, without what USDA's names often repeat: the brand at the
 * start ("KRUSTEAZ, APPLE CINNAMON PANCAKE MIX"), since the brand is shown beside the name, and a
 * flavor at the end that the name already says ("BUTTERMILK COMPLETE PANCAKE MIX, BUTTERMILK").
 * Then put in title case like displayName.
 */
export function productName(name: string, brand: string | null): string {
  if (name.trim() === '') return UNNAMED;
  // ", " separates parts; a comma inside a number ("1,000") doesn't.
  let parts = name
    .trim()
    .split(/,\s+/)
    .filter((p) => p !== '');
  if (parts.length > 1 && brand && sameWords(parts[0]!, brand)) parts = parts.slice(1);
  while (parts.length > 1) {
    const before = new Set(parts.slice(0, -1).flatMap(wordsOf));
    const last = wordsOf(parts[parts.length - 1]!);
    if (last.length === 0 || !last.every((w) => before.has(w))) break;
    parts = parts.slice(0, -1);
  }
  return displayName(parts.join(', '));
}

/** A product saved from a label photo, before any database names it. */
const UNNAMED = 'Unnamed product';

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '' && w !== 'and');
}

function sameWords(a: string, b: string): boolean {
  return wordsOf(a).join(' ') === wordsOf(b).join(' ');
}

const SOURCE_NAMES: Record<IngredientSource, string> = {
  label_photo: 'a label photo',
  usda: 'USDA data',
  open_food_facts: 'Open Food Facts',
  manual: 'our own records',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Ingredients from USDA data, May 2025". */
export function sourceLine(ingredients: LookupIngredients): string {
  return `Ingredients from ${listOrigin(ingredients.source, ingredients.sourceDate)}`;
}

/** Where a list came from and when, short: "USDA data, May 2025", "Open Food Facts, Jun 2026". */
export function listOrigin(source: IngredientSource, sourceDate: string): string {
  const [year, month] = sourceDate.split('-');
  const monthName = MONTHS[Number(month) - 1];
  const when = monthName && year ? `, ${monthName} ${year}` : '';
  return `${SOURCE_NAMES[source] ?? source}${when}`;
}

/**
 * A stored 14-digit barcode as it's printed under the bars, so the shopper can match it against
 * the package: a UPC-A as "0 44000 08377 9", an EAN-13 as "5 330503 434565". A UPC-E is stored
 * as its UPC-A, so a small package's 8-digit code shows in its longer form.
 */
export function printedBarcode(barcode: string): string {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length !== 14) return digits;
  if (digits.startsWith('00')) {
    const upc = digits.slice(2);
    return `${upc[0]} ${upc.slice(1, 6)} ${upc.slice(6, 11)} ${upc[11]}`;
  }
  if (digits.startsWith('0')) {
    const ean = digits.slice(1);
    return `${ean[0]} ${ean.slice(1, 7)} ${ean.slice(7)}`;
  }
  return digits;
}

/** Why the label is worth checking, in a line under the source: "From a database, not a label photo". */
export function checkLabelNote(reasons: CheckLabelReason[]): string | null {
  const parts: string[] = [];
  if (reasons.includes('database')) parts.push('From a database, not a label photo');
  if (reasons.includes('old')) parts.push('More than 6 months old');
  return parts.length > 0 ? parts.join(' · ') : null;
}
