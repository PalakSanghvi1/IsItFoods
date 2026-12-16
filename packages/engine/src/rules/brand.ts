/**
 * Brand rules with a list of products (build plan steps 5.6a to 5.6g; docs/architecture.md, "Brand
 * rules with a list of products"): which products a brand rule takes in, and whether a product is
 * another size of one of its members. The admin page and admin-review both run these on what the
 * database gives them.
 *
 * Judging doesn't change. Each product a brand rule covers is an ordinary product rule, checked
 * against its own list, so the engine never sees a brand rule, and its `brand` scope stays as it is.
 */
import type { KnowledgeBase } from '../knowledge-base/types.ts';
import { isDate, usesAllProblems, type EvidenceKind } from './rules.ts';

/**
 * The only evidence that can make a brand rule: a maker's statement (a company representative's
 * answer is one) or a certification. Not a shopper's word, and not wording printed on one package,
 * which is about that package.
 */
export const BRAND_RULE_EVIDENCE_KINDS: readonly EvidenceKind[] = [
  'manufacturer_statement',
  'certification',
];

/** A product a brand rule doesn't take in, though its brand is one of the rule's names. */
export type BrandRuleException =
  /** A product, by its stored barcode (GTIN-14). */
  | { barcode: string }
  /** Words a product's name must not have all of: "Maker's Reserve". */
  | { words: string };

/** A brand rule, as `brand_rules` stores it, with its exceptions. */
export interface BrandRule {
  /** The brand names it takes in, as the sources print them, in lower case: "tillamook". */
  brandTexts: string[];
  /** The makers it takes in, as USDA prints them (its brand owner), in lower case. */
  brandOwners: string[];
  /** "US" at launch. */
  market: string;
  /** What it says, as a product rule does: this ingredient comes from these categories. */
  ingredient: string;
  within?: string;
  comesFrom: string[];
  /** The maker uses every one of them and doesn't say which product has which (`SourceRule`). */
  usesAll?: true;
  evidence: { kind: EvidenceKind; date: string };
  exceptions: BrandRuleException[];
}

/** A product as our sources describe it. */
export interface BrandProduct {
  /** As stored: a zero-padded GTIN-14. */
  barcode: string;
  /** Defaults to "US": every product we import is taken as US. */
  market?: string;
  /** Our name for it, from USDA (`products.name`). */
  name?: string | null;
  /** USDA's brand and maker (`products.brand_name` and `brand_owner`). */
  brandName?: string | null;
  brandOwner?: string | null;
  /** Open Food Facts' name and brands (comma-separated), for a product it has. */
  off?: { name?: string | null; brands?: string | null } | null;
}

/** Why a brand rule doesn't take a product in. */
export type NotTakenIn =
  /** It's sold in another market. */
  | 'market'
  /** Its barcode is one stores reuse for their own goods (`isStoreBarcode`). */
  | 'store_barcode'
  /** None of its brands is one of the rule's names. */
  | 'brand'
  /** USDA names a maker that isn't one of the rule's. */
  | 'maker'
  /** It's one of the rule's exceptions. */
  | 'exception';

export type TakenIn =
  { takenIn: true } | { takenIn: false; why: NotTakenIn; exception?: BrandRuleException };

/** Why a product isn't another size of a member. */
export type NotSame = 'name' | 'maker' | 'prefix';

export type SameProduct = { same: true } | { same: false; why: NotSame };

/** A brand name or maker as a brand rule compares it: in lower case, trimmed. */
export function brandText(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * A product's brands, as `admin_brand_products` reads them: USDA's brand (or its maker, where it
 * prints no brand), or else each of Open Food Facts' comma-separated brands. Open Food Facts'
 * count only where we have none of our own, as it often names a distributor or a second brand
 * ("Belgioioso, Mauro & Gianni").
 */
export function productBrands(product: BrandProduct): string[] {
  const ours = filled(product.brandName) ?? filled(product.brandOwner);
  if (ours !== undefined) return [brandText(ours)];
  return (product.off?.brands ?? '')
    .split(',')
    .map(brandText)
    .filter((b) => b !== '');
}

/**
 * Whether a brand rule takes a product in: it's in the rule's market, its barcode isn't one stores
 * reuse, one of its brands is exactly one of the rule's names (after lower case and trimming), its
 * maker is one of the rule's wherever USDA names one, and it isn't an exception. Names are compared
 * exactly because similar ones are often other companies: "Tillamook Country Smoker" makes jerky,
 * and USDA has Skippy jars from two makers.
 */
export function brandTakesIn(
  rule: Pick<BrandRule, 'brandTexts' | 'brandOwners' | 'market' | 'exceptions'>,
  product: BrandProduct,
): TakenIn {
  if ((product.market ?? 'US') !== rule.market) return { takenIn: false, why: 'market' };
  if (isStoreBarcode(product.barcode)) return { takenIn: false, why: 'store_barcode' };
  const names = new Set(rule.brandTexts.map(brandText));
  if (!productBrands(product).some((b) => names.has(b))) return { takenIn: false, why: 'brand' };
  const maker = filled(product.brandOwner);
  if (maker !== undefined && !rule.brandOwners.some((m) => brandText(m) === brandText(maker))) {
    return { takenIn: false, why: 'maker' };
  }
  const exception = rule.exceptions.find((e) => isException(e, product));
  if (exception) return { takenIn: false, why: 'exception', exception };
  return { takenIn: true };
}

/**
 * Whether a barcode is one stores give their own goods, which a brand's other product can carry
 * elsewhere: a UPC-A starting with 2 (weighed and priced in the store) or 4 (the store's own use),
 * or an EAN-13 starting with 20 to 29. Stored as a GTIN-14, those start with 002, 004 or 02.
 */
export function isStoreBarcode(barcode: string): boolean {
  return /^(?:00[24]|02)/.test(barcode);
}

/**
 * Whether `product` is another size of `member`: the same name as words, with at least one besides
 * the brand's (`nameWords`); the same maker, which USDA names for both; and the same first eight
 * digits of the GTIN-14, which hold a US maker's company prefix. It doesn't look at their lists:
 * covering one automatically also needs exactly the member's list (step 5.6g).
 */
export function sameProduct(
  rule: Pick<BrandRule, 'brandTexts'>,
  member: BrandProduct,
  product: BrandProduct,
): SameProduct {
  const brand = brandWords(rule);
  const named = nameWords(member.name ?? '', brand);
  const other = nameWords(product.name ?? '', brand);
  if (named.size === 0 || named.size !== other.size || [...named].some((w) => !other.has(w))) {
    return { same: false, why: 'name' };
  }
  const maker = filled(member.brandOwner);
  const otherMaker = filled(product.brandOwner);
  if (
    maker === undefined ||
    otherMaker === undefined ||
    brandText(maker) !== brandText(otherMaker)
  ) {
    return { same: false, why: 'maker' };
  }
  const gtin = /^\d{14}$/;
  if (
    !gtin.test(member.barcode) ||
    !gtin.test(product.barcode) ||
    member.barcode.slice(0, 8) !== product.barcode.slice(0, 8)
  ) {
    return { same: false, why: 'prefix' };
  }
  return { same: true };
}

/**
 * A product's name as a set of words, for telling sizes of one product apart from other products:
 * in lower case, without accents, apostrophes or punctuation, without package sizes ("16 oz",
 * "12 count", "4 x 1.5 oz") and without the brand's own words. So "Peanut Butter Spread, Creamy,
 * Creamy" and "SKIPPY CREAMY PEANUT BUTTER SPREAD 40 OZ" are the same. Only package sizes go:
 * a number with any other word ("100% whole wheat", "4 cheese") stays, so it can only tell two
 * products apart.
 */
export function nameWords(name: string, brand: ReadonlySet<string> = new Set()): Set<string> {
  return new Set(words(name.replace(PACKAGE_SIZE, ' ')).filter((w) => !brand.has(w)));
}

/** The words of a brand rule's names: "thomas'" is "thomas". */
export function brandWords(rule: Pick<BrandRule, 'brandTexts'>): Set<string> {
  return new Set(rule.brandTexts.flatMap(words));
}

/**
 * Every problem with a brand rule before it's stored, as readable messages: the evidence it rests
 * on, what it says, and the names, makers and exceptions it matches with. An empty list means none.
 */
export function brandRuleProblems(rule: BrandRule, kb: KnowledgeBase): string[] {
  const problems: string[] = [];
  if (!BRAND_RULE_EVIDENCE_KINDS.includes(rule.evidence.kind)) {
    problems.push('Only a maker’s statement or a certification can make a brand rule.');
  }
  if (!isDate(rule.evidence.date)) problems.push('Give the date of the evidence.');
  const ingredients = new Set(kb.ingredients.map((i) => i.id));
  const categories = new Set(kb.categories.map((c) => c.id));
  for (const id of [rule.ingredient, rule.within]) {
    if (id !== undefined && !ingredients.has(id)) problems.push(`Unknown ingredient "${id}".`);
  }
  if (rule.comesFrom.length === 0) problems.push('Say where the ingredient comes from.');
  for (const c of rule.comesFrom) {
    if (!categories.has(c)) problems.push(`Unknown source "${c}".`);
  }
  if (rule.usesAll) problems.push(...usesAllProblems(rule.comesFrom, rule.evidence.kind));
  if (rule.brandTexts.length === 0) problems.push('Pick at least one of the brand’s names.');
  for (const [list, what] of [
    [rule.brandTexts, 'Brand names'],
    [rule.brandOwners, 'Makers'],
  ] as const) {
    if (list.some((t) => t === '' || t !== brandText(t))) {
      problems.push(`${what} are kept in lower case, without spacing at either end.`);
    }
    if (new Set(list).size !== list.length) problems.push(`${what} are listed once each.`);
  }
  for (const e of rule.exceptions) {
    if ('barcode' in e && !/^\d{14}$/.test(e.barcode)) {
      problems.push(`An exception’s barcode “${e.barcode}” isn’t a stored barcode.`);
    }
    if ('words' in e && words(e.words).length === 0) {
      problems.push('An exception’s words have no letter or digit.');
    }
  }
  return problems;
}

/**
 * A package size in a name, as USDA's names print them: a number, then a unit of weight, volume or
 * count ("16 oz", "8oz", "64 fl oz", "1/2 gal", "24ct", "10 slices"), maybe after a count of packs
 * ("4 x 1.5 oz"). Grams and milliliters are left alone, since a name with "10 g" is as likely to
 * say how much protein is in it.
 */
const PACKAGE_SIZE = new RegExp(
  String.raw`(?<![\p{L}\p{N}.])(?:\d+\s*[x×]\s*)?(?:\d+\s*/\s*\d+|\d+(?:\.\d+)?|\.\d+)\s*-?\s*` +
    String.raw`(?:fl\.?\s*oz|oz|ounces?|lbs?|pounds?|ct|count|pk|packs?|qt|quarts?|gal|gallons?|pt|pints?|slices)` +
    String.raw`\.?(?![\p{L}\p{N}])`,
  'giu',
);

/** Text as words: without accents, in lower case, apostrophes dropped, split at anything else. */
function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['‘’ʼ`´]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');
}

/**
 * Whether an exception names a product: its barcode, or every word of the exception in one of its
 * names (ours or Open Food Facts'). Adding one retires the members it names.
 */
export function isException(exception: BrandRuleException, product: BrandProduct): boolean {
  if ('barcode' in exception) return exception.barcode === product.barcode;
  const wanted = words(exception.words);
  if (wanted.length === 0) return false;
  return [product.name, product.off?.name].some((name) => {
    const has = new Set(words(name ?? ''));
    return wanted.every((w) => has.has(w));
  });
}

/** The text, trimmed, or undefined when there's none. */
function filled(text: string | null | undefined): string | undefined {
  const trimmed = text?.trim();
  return trimmed ? trimmed : undefined;
}
