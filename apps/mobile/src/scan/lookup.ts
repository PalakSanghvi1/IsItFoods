/**
 * Looks a scanned barcode up with the database function `lookup_product` (build plan step 3.5),
 * and reads its answer. Plain TypeScript with no React Native imports, so the tests run it in Node.
 */
import { normalizeBarcode } from '@isitfoods/engine';

import { readClaims, type Claim } from './claims';
import { readPhoto } from './photo';

/** Why the result suggests checking the label: no list, a list from a database, or an old one. */
export type CheckLabelReason = 'missing' | 'database' | 'old';

export type IngredientSource = 'label_photo' | 'usda' | 'open_food_facts' | 'manual';

export interface LookupProduct {
  name: string;
  brand: string | null;
  /** The package size as printed, such as "19 oz", when known. */
  size: string | null;
  /** Claims from the package that tell it apart from look-alikes, such as gluten free. */
  claims: Claim[];
  /** The ids verified rules are scoped to. Open Food Facts products have none. */
  brandId: string | null;
  productLineId: string | null;
  manufacturerId: string | null;
}

export interface LookupIngredients {
  text: string;
  source: IngredientSource;
  /** When the list was read or published, as YYYY-MM-DD. */
  sourceDate: string;
  /** The fingerprint verified rules were checked against. */
  fingerprint: string;
}

export interface ProductLookup {
  /** The 14-digit form the database stores. */
  barcode: string;
  found: boolean;
  product: LookupProduct | null;
  ingredients: LookupIngredients | null;
  checkLabel: boolean;
  checkLabelReasons: CheckLabelReason[];
  /** The Open Food Facts credit its license asks for, when the data came from there. */
  attribution: { text: string; url: string; licenseUrl: string } | null;
  /** Where the package's front photo is on Open Food Facts (see photoUrl), or null. */
  photo: string | null;
}

export interface Rpc {
  rpc<T>(name: string, args: Record<string, unknown>): Promise<T>;
}

/** Looks the barcode up, or returns null when it isn't a valid product barcode. */
export async function lookUpBarcode(api: Rpc, scanned: string): Promise<ProductLookup | null> {
  const barcode = normalizeBarcode(scanned);
  if (!barcode) return null;
  return readLookup(await api.rpc<unknown>('lookup_product', { barcode }));
}

/**
 * Reads `lookup_product`'s answer, which uses the database's snake_case names, or a saved
 * `ProductLookup`, which uses camelCase. Throws if it's neither.
 */
export function readLookup(value: unknown): ProductLookup {
  const v = object(value, 'lookup');
  const product = v.product == null ? null : object(v.product, 'product');
  const ingredients = v.ingredients == null ? null : object(v.ingredients, 'ingredients');
  const attribution = v.attribution == null ? null : object(v.attribution, 'attribution');
  return {
    barcode: string(v.barcode, 'barcode'),
    found: v.found === true,
    product: product && {
      // A product first saved from a label photo has no name yet.
      name: optionalString(product.name) ?? '',
      brand: optionalString(product.brand),
      size: optionalString(product.size),
      claims: readClaims(product.claims),
      brandId: optionalString(product.brand_id ?? product.brandId),
      productLineId: optionalString(product.product_line_id ?? product.productLineId),
      manufacturerId: optionalString(product.manufacturer_id ?? product.manufacturerId),
    },
    // A row without text has no list to judge.
    ingredients:
      ingredients && typeof ingredients.text === 'string' && ingredients.text.trim() !== ''
        ? {
            text: ingredients.text,
            source: string(ingredients.source, 'ingredient source') as IngredientSource,
            sourceDate: string(ingredients.source_date ?? ingredients.sourceDate, 'source date'),
            fingerprint: optionalString(ingredients.fingerprint) ?? '',
          }
        : null,
    checkLabel: (v.check_label ?? v.checkLabel) === true,
    checkLabelReasons: (Array.isArray(v.check_label_reasons ?? v.checkLabelReasons)
      ? ((v.check_label_reasons ?? v.checkLabelReasons) as unknown[])
      : []
    ).filter((r): r is CheckLabelReason => r === 'missing' || r === 'database' || r === 'old'),
    attribution: attribution && {
      text: string(attribution.text, 'attribution text'),
      url: string(attribution.url, 'attribution link'),
      licenseUrl: string(attribution.license_url ?? attribution.licenseUrl, 'license link'),
    },
    photo: readPhoto(v.photo),
  };
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Not a ${what}`);
  }
  return value as Record<string, unknown>;
}

function string(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new Error(`Missing ${what}`);
  return value;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}
