/**
 * Finds products by name with the database function `search_products` (build plan step 4.7), the
 * fallback when there's no barcode to scan. Plain TypeScript with no React Native imports, so the
 * tests run it in Node.
 */
import { normalizeBarcode } from '@isitfoods/engine';

import { readClaims, type Claim } from './claims';
import type { IngredientSource, Rpc } from './lookup';
import { readPhoto } from './photo';

export interface ProductMatch {
  /** The 14-digit form the database stores. */
  barcode: string;
  name: string;
  brand: string | null;
  size: string | null;
  hasIngredients: boolean;
  /** Where its newest ingredient list came from, and when (YYYY-MM-DD). Null without a list. */
  source: IngredientSource | null;
  sourceDate: string | null;
  /** Where the package's front photo is on Open Food Facts (see photoUrl), or null. */
  photo: string | null;
  /** Claims from the package that tell it apart from look-alikes, such as gluten free. */
  claims: Claim[];
}

/** The credit Open Food Facts' license asks for wherever its data is shown, as lookup_product gives it. */
export const OPEN_FOOD_FACTS_CREDIT =
  'Contains data from Open Food Facts, available under the Open Database License.';
export const OPEN_DATABASE_LICENSE_URL = 'https://opendatacommons.org/licenses/odbl/1.0/';

/** Whether a result shows data from Open Food Facts: its list, or its claims. */
export function fromOpenFoodFacts(match: ProductMatch): boolean {
  return match.source === 'open_food_facts' || match.claims.length > 0;
}

/** Searches start once this many letters are typed; fewer would match too much to be useful. */
export const MIN_SEARCH_LENGTH = 3;

/** Products whose name or brand matches, best first. Empty for a search that's too short. */
export async function searchProducts(api: Rpc, text: string): Promise<ProductMatch[]> {
  const search = text.trim();
  if (search.length < MIN_SEARCH_LENGTH) return [];
  return readMatches(await api.rpc<unknown>('search_products', { search, max_results: 20 }));
}

/**
 * Reads `search_products`' rows, leaving out any that can't be read. A barcode can come back twice:
 * a product of ours without a USDA list keeps its Open Food Facts row, and both names can match.
 * Only its first, best-ranked row is kept, since the screen lists results by barcode.
 */
export function readMatches(value: unknown): ProductMatch[] {
  if (!Array.isArray(value)) throw new Error('Not a list of products');
  const matches: ProductMatch[] = [];
  const seen = new Set<string>();
  for (const row of value as Record<string, unknown>[]) {
    if (typeof row?.barcode !== 'string' || typeof row.name !== 'string') continue;
    if (seen.has(row.barcode)) continue;
    seen.add(row.barcode);
    matches.push({
      barcode: row.barcode,
      name: row.name,
      brand: typeof row.brand === 'string' && row.brand.trim() !== '' ? row.brand : null,
      size: typeof row.size === 'string' && row.size.trim() !== '' ? row.size : null,
      hasIngredients: row.has_ingredients === true,
      source: typeof row.source === 'string' ? (row.source as IngredientSource) : null,
      sourceDate: typeof row.source_date === 'string' ? row.source_date : null,
      photo: readPhoto(row.photo),
      claims: readClaims(row.claims),
    });
  }
  return matches;
}

/**
 * The barcode in what was typed, when it's only the numbers under a barcode ("0 12345 67890 5"),
 * so the screen can offer to look it up directly. Null otherwise.
 */
export function typedBarcode(text: string): string | null {
  if (!/^[\d\s-]+$/.test(text.trim())) return null;
  return normalizeBarcode(text) ? text.replace(/\D/g, '') : null;
}
